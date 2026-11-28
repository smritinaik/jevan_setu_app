import * as Location from 'expo-location';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, Easing, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import LiveMap, { MapItem } from '../../../components/LiveMap';
import RippleButton from '../../../components/RippleButton';
import { useAuth } from '../../../context/AuthContext';
import { Junction, supabase } from '../../../lib/supabase';
import { C } from '../../../lib/theme';
import AmbulanceRoad from '../../../components/AmbulanceRoad';

// Header colour: same brighter blood-red as the police screen. Change this one value to tune it.
const HEADER_BG = '#4c000b';

const DEVICE_NAME = 'siren1'; // must match DEVICE_NAME in the ESP32 code

// Finds the ESP32's current IP in Supabase, then asks it to run the siren for 5 s
async function triggerSiren(): Promise<boolean> {
  try {
    const { data } = await supabase
      .from('devices')
      .select('ip')
      .eq('name', DEVICE_NAME)
      .maybeSingle();
    if (!data?.ip) {
      console.log('ESP32 IP not found in devices table');
      return false;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    try {
      const res = await fetch(`http://${data.ip}/siren`, { signal: ctrl.signal });
      return res.ok;
    } finally {
      clearTimeout(t);
    }
  } catch (e) {
    console.log('ESP32 not reachable', e);
    return false;
    
  }
}

type Phase = 'idle' | 'select' | 'active';
type SirenStatus = 'pending' | 'ok' | 'fail';

/* blinking red strip on top of the emergency card (UI only) */
function BlinkStrip() {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const l = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.25, duration: 450, useNativeDriver: true }),
        Animated.timing(v, { toValue: 1, duration: 450, useNativeDriver: true }),
      ])
    );
    l.start();
    return () => l.stop();
  }, [v]);
  return <Animated.View style={[s.blinkStrip, { opacity: v }]} />;
}

export default function Driver() {
  const { profile, signOut } = useAuth();
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('idle');
  const [junctions, setJunctions] = useState<Junction[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [destination, setDestination] = useState('');
  const [tripId, setTripId] = useState<string | null>(null);
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sirenStatus, setSirenStatus] = useState<SirenStatus>('pending');
  const watcher = useRef<Location.LocationSubscription | null>(null);
  const lastPush = useRef(0);

  useEffect(() => () => { watcher.current?.remove(); }, []);

  async function onSOS() {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return Alert.alert('Location permission is needed');
    const { data, error } = await supabase.from('junctions').select('*').order('name');
    if (error) return Alert.alert('Error', error.message);
    setJunctions((data as Junction[]) ?? []);
    try {
      const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setPos({ lat: p.coords.latitude, lng: p.coords.longitude });
    } catch {}
    setSelected([]);
    setPhase('select');
  }

  function toggle(id: string) {
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  async function startEmergency() {
    if (!destination.trim()) return Alert.alert('Enter the destination hospital');

    // buzzer + LED for 5 s, no matter what (runs in the background)
    setSirenStatus('pending');
    triggerSiren().then((ok) => setSirenStatus(ok ? 'ok' : 'fail'));

    setBusy(true);
    try {
      let lat: number, lng: number;
      try {
        const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        lat = p.coords.latitude;
        lng = p.coords.longitude;
      } catch {
        if (!pos) throw new Error('Could not get your location. Turn on GPS or go outside.');
        lat = pos.lat;
        lng = pos.lng;
      }
      setPos({ lat, lng });

      const { data: trip, error } = await supabase.from('trips').insert({
        driver_id: profile!.id,
        driver_name: profile!.full_name,
        destination: destination.trim(),
        junction_ids: selected,
        lat, lng,
        status: 'active',
      }).select().single();
      if (error) throw error;

      const commands: { trip_id: string; junction_id: string | null }[] = selected.length
        ? selected.map((j) => ({ trip_id: trip.id, junction_id: j }))
        : [{ trip_id: trip.id, junction_id: null }];
      const { error: e2 } = await supabase.from('siren_commands').insert(commands as any);
      if (e2) throw e2;

      setTripId(trip.id);
      watcher.current = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 10, timeInterval: 3000 },
        (loc) => {
          const la = loc.coords.latitude, ln = loc.coords.longitude;
          setPos({ lat: la, lng: ln });
          if (Date.now() - lastPush.current > 3000) {
            lastPush.current = Date.now();
            supabase.from('trips')
              .update({ lat: la, lng: ln, updated_at: new Date().toISOString() })
              .eq('id', trip.id).then();
          }
        }
      );
      setPhase('active');
    } catch (e: any) {
      Alert.alert('Could not start', e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  async function endTrip() {
    watcher.current?.remove();
    watcher.current = null;
    if (tripId) await supabase.from('trips').update({ status: 'ended' }).eq('id', tripId);
    setTripId(null);
    setDestination('');
    setSelected([]);
    setSirenStatus('pending');
    setPhase('idle');
  }

  const mapItems: MapItem[] = useMemo(() => {
    const items: MapItem[] = junctions.map((j) => ({
      lat: j.lat, lng: j.lng, label: j.name,
      type: selected.includes(j.id) ? 'selected' : 'junction',
    }));
    if (phase === 'active') {
      const sel = items.filter((i) => i.type === 'selected');
      if (pos) sel.push({ lat: pos.lat, lng: pos.lng, label: 'You', type: 'ambulance' });
      return sel;
    }
    if (pos) items.push({ lat: pos.lat, lng: pos.lng, label: 'You', type: 'ambulance' });
    return items;
  }, [junctions, selected, pos, phase]);

  const sirenText =
    sirenStatus === 'ok' ? 'Siren module: triggered ✅'
    : sirenStatus === 'fail' ? 'Siren module: not reachable ⚠️'
    : 'Siren module: contacting…';

  const sirenBg =
    sirenStatus === 'ok' ? C.green
    : sirenStatus === 'fail' ? '#C77700'
    : 'rgba(255,255,255,0.18)';

  const initial = (profile?.full_name || profile?.email || '?').trim().charAt(0).toUpperCase();

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      {phase === 'idle' && <AmbulanceRoad />}

      {/* ---------- header ---------- */}
      <View style={[s.header, { paddingTop: insets.top + 12 }]}>
        <View style={s.headerRow}>
          <View style={s.headerLeft}>
            <View style={s.avatar}><Text style={s.avatarText}>{initial}</Text></View>
            <View style={{ flexShrink: 1 }}>
              <Text style={s.hi}>Ambulance Driver</Text>
              <Text style={s.name} numberOfLines={1}>{profile?.full_name || profile?.email}</Text>
            </View>
          </View>
          <Pressable onPress={signOut} style={({ pressed }) => [s.logoutBtn, pressed && { opacity: 0.7 }]}>
            <Text style={s.logout}>Logout</Text>
          </Pressable>
        </View>
      </View>

      {/* ---------- idle: SOS ---------- */}
      {phase === 'idle' && (
        <View style={{ flex: 1, paddingHorizontal: 18, paddingTop: 18 }}>
          <Text style={s.heading}>Ready to respond</Text>
          <Text style={s.headingSub}>Press SOS to see the siren-equipped junctions on your route.</Text>
          <View style={[s.center, { paddingBottom: 130 }]}>
            <RippleButton label="SOS" sub="TAP IN EMERGENCY" onPress={onSOS} />
          </View>
        </View>
      )}

      {/* ---------- select junctions + destination ---------- */}
      {phase === 'select' && (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <ScrollView
            contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: insets.bottom + 28 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            <View style={s.titleRow}>
              <View style={{ flex: 1 }}>
                <Text style={s.title}>Junctions with sirens</Text>
                <Text style={s.hint}>Select the ones on your route</Text>
              </View>
              <View style={s.countPill}>
                <Text style={s.countText}>{selected.length} selected</Text>
              </View>
            </View>

            <View style={s.mapWrap}>
              <LiveMap items={mapItems} height={220} />
            </View>

            {junctions.map((j) => {
              const on = selected.includes(j.id);
              return (
                <Pressable
                  key={j.id}
                  onPress={() => toggle(j.id)}
                  style={({ pressed }) => [s.row, on && s.rowOn, pressed && { opacity: 0.85 }]}>
                  <View style={[s.rowIcon, on && s.rowIconOn]}><Text style={{ fontSize: 18 }}>🚦</Text></View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.rowName, on && { color: C.maroon }]}>{j.name}</Text>
                    <Text style={s.rowSub}>Siren-equipped junction</Text>
                  </View>
                  <View style={[s.check, on && s.checkOn]}>{on && <Text style={s.tick}>✓</Text>}</View>
                </Pressable>
              );
            })}

            <Text style={s.fieldLabel}>Where are you taking the patient?</Text>
            <View style={s.inputWrap}>
              <Text style={{ fontSize: 20 }}>🏥</Text>
              <TextInput
                style={s.inputInner}
                placeholder="Destination hospital"
                placeholderTextColor={C.muted}
                value={destination}
                onChangeText={setDestination}
              />
            </View>

            <Pressable
              style={({ pressed }) => [s.start, busy && { opacity: 0.7 }, pressed && { opacity: 0.9 }]}
              onPress={startEmergency}
              disabled={busy}>
              <Text style={s.startText}>{busy ? 'STARTING…' : '🚨 START EMERGENCY'}</Text>
            </Pressable>
            <Pressable onPress={() => setPhase('idle')}><Text style={s.cancel}>Cancel</Text></Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      )}

      {/* ---------- emergency active ---------- */}
      {phase === 'active' && (
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: insets.bottom + 28 }}
          showsVerticalScrollIndicator={false}>
          <View style={s.banner}>
            <BlinkStrip />
            <View style={s.bannerTop}>
              <Text style={s.siren}>🚨</Text>
              <View style={{ flex: 1 }}>
                <Text style={s.bannerTitle}>EMERGENCY ACTIVE</Text>
                <Text style={s.bannerTag}>Police and sirens alerted</Text>
              </View>
            </View>

            <View style={s.infoPanel}>
              <View style={s.infoRow}>
                <Text style={s.infoKey}>To</Text>
                <Text style={s.infoVal}>{destination}</Text>
              </View>
              <View style={s.rowDivider} />
              <View style={s.infoRow}>
                <Text style={s.infoKey}>Sirens</Text>
                <Text style={s.infoVal}>{selected.length || 'default'} junction(s)</Text>
              </View>
            </View>

            <View style={[s.sirenPill, { backgroundColor: sirenBg }]}>
              <Text style={s.sirenPillText}>{sirenText}</Text>
            </View>
          </View>

          <View style={s.mapHeader}>
            <Text style={s.mapTitle}>Live map</Text>
            <View style={s.livePill}>
              <View style={s.liveDot} />
              <Text style={s.liveText}>LIVE</Text>
            </View>
          </View>
          <View style={s.mapWrap}>
            <LiveMap items={mapItems} height={360} />
          </View>

          <Pressable style={({ pressed }) => [s.end, pressed && { opacity: 0.9 }]} onPress={endTrip}>
            <Text style={s.startText}>END TRIP / RESET ALERTS</Text>
          </Pressable>
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.peach },

  /* header */
  header: {
    backgroundColor: HEADER_BG,
    paddingHorizontal: 18,
    paddingBottom: 22,
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
    elevation: 8,
    shadowColor: C.maroonDark,
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 12, flexShrink: 1 },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.4)',
  },
  avatarText: { color: C.maroon, fontWeight: '900', fontSize: 20 },
  hi: { color: '#FFD9CC', fontWeight: '700', fontSize: 11, letterSpacing: 1, textTransform: 'uppercase' },
  name: { color: '#fff', fontSize: 19, fontWeight: '900' },
  logoutBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  logout: { color: '#fff', fontWeight: '800' },

  /* idle */
  heading: { color: C.maroon, fontSize: 24, fontWeight: '900', marginTop: 8 },
  headingSub: { color: C.muted, fontWeight: '600', marginTop: 4, marginBottom: 8 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  /* select */
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { color: C.maroon, fontSize: 22, fontWeight: '900' },
  hint: { color: C.muted, fontWeight: '600', marginTop: 2 },
  countPill: {
    backgroundColor: '#fff',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: C.peachDark,
  },
  countText: { color: C.maroon, fontWeight: '800', fontSize: 12 },
  mapWrap: {
    borderRadius: 22,
    overflow: 'hidden',
    elevation: 3,
    backgroundColor: '#fff',
    borderWidth: 3,
    borderColor: '#fff',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 16,
    backgroundColor: '#fff',
    borderWidth: 2,
    borderColor: 'transparent',
    elevation: 1,
  },
  rowOn: { backgroundColor: '#FFF1EC', borderColor: C.maroon },
  rowIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: C.peach,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowIconOn: { backgroundColor: '#fff' },
  rowName: { color: C.text, fontSize: 16, fontWeight: '800' },
  rowSub: { color: C.muted, fontSize: 12, fontWeight: '600', marginTop: 1 },
  check: {
    width: 26,
    height: 26,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: C.peachDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: C.maroon, borderColor: C.maroon },
  tick: { color: '#fff', fontSize: 14, fontWeight: '900' },
  fieldLabel: { color: C.maroon, fontWeight: '800', fontSize: 15, marginTop: 6 },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#fff',
    borderRadius: 16,
    paddingHorizontal: 14,
    borderWidth: 2,
    borderColor: C.peachDark,
  },
  inputInner: { flex: 1, paddingVertical: 14, fontSize: 16, color: C.text },
  start: {
    backgroundColor: C.maroon,
    borderRadius: 16,
    padding: 18,
    alignItems: 'center',
    elevation: 6,
    shadowColor: C.maroonDark,
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  end: { backgroundColor: C.maroonDark, borderRadius: 16, padding: 18, alignItems: 'center', elevation: 4 },
  startText: { color: '#fff', fontWeight: '900', letterSpacing: 1, fontSize: 16 },
  cancel: { color: C.maroon, textAlign: 'center', fontWeight: '700', padding: 8 },

  /* active */
  banner: { backgroundColor: C.maroon, borderRadius: 22, padding: 18, gap: 14, elevation: 8, overflow: 'hidden' },
  blinkStrip: { position: 'absolute', top: 0, left: 0, right: 0, height: 5, backgroundColor: '#FF5252' },
  bannerTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  siren: { fontSize: 34 },
  bannerTitle: { color: '#fff', fontSize: 20, fontWeight: '900', letterSpacing: 0.5 },
  bannerTag: { color: '#FFB4A8', fontWeight: '700', fontSize: 13, marginTop: 2 },
  infoPanel: { backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 8 },
  rowDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.18)' },
  infoKey: { color: '#FFD9CC', fontWeight: '700' },
  infoVal: { color: '#fff', fontWeight: '800', flexShrink: 1, textAlign: 'right' },
  sirenPill: { alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 14 },
  sirenPillText: { color: '#fff', fontWeight: '800' },

  mapHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  mapTitle: { color: C.maroon, fontSize: 18, fontWeight: '900' },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#fff',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#E53935' },
  liveText: { color: C.maroon, fontWeight: '900', fontSize: 11, letterSpacing: 1 },
});