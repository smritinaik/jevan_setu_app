import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, Vibration, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useAuth } from '../../../context/AuthContext';
import { supabase, Junction, Trip } from '../../../lib/supabase';
import LiveMap, { MapItem } from '../../../components/LiveMap';
import { distanceKm, etaMinutes } from '../../../lib/geo';
import { C } from '../../../lib/theme';
import AmbulanceRoad from '../../../components/AmbulanceRoad';

// Header colour: a brighter blood-red than the dark maroon. Change this one value to tune it.
const HEADER_BG = '#4c000b';

/* Green pulsing ripple button (UI only) */
function GreenRipple({ size = 150, onPress }: { size?: number; onPress: () => void }) {
  const rings = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;

  useEffect(() => {
    const anims = rings.map((v, i) =>
      Animated.sequence([
        Animated.delay(i * 800),
        Animated.loop(
          Animated.timing(v, {
            toValue: 1,
            duration: 2400,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          })
        ),
      ])
    );
    anims.forEach((a) => a.start());
    return () => anims.forEach((a) => a.stop());
  }, [rings]);

  const box = size * 2;

  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      {rings.map((v, i) => (
        <Animated.View
          key={i}
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: C.green,
            opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }),
            transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 2] }) }],
          }}
        />
      ))}
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: C.green,
            alignItems: 'center',
            justifyContent: 'center',
            elevation: 10,
            shadowColor: '#000',
            shadowOpacity: 0.25,
            shadowRadius: 10,
            shadowOffset: { width: 0, height: 6 },
            borderWidth: 6,
            borderColor: 'rgba(255,255,255,0.35)',
          },
          pressed && { transform: [{ scale: 0.96 }] },
        ]}>
        <Text style={{ color: '#fff', fontSize: size * 0.18, fontWeight: '900', letterSpacing: 2 }}>ACTIVE</Text>
        <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 10, fontWeight: '800', letterSpacing: 1.5, marginTop: 3 }}>
          GO ON DUTY
        </Text>
      </Pressable>
    </View>
  );
}

/* small pulsing white dot for the "on duty" card */
function PulseDot() {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const l = Animated.loop(
      Animated.timing(v, { toValue: 1, duration: 1400, easing: Easing.out(Easing.quad), useNativeDriver: true })
    );
    l.start();
    return () => l.stop();
  }, [v]);
  return (
    <View style={{ width: 22, height: 22, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        style={{
          position: 'absolute',
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: '#fff',
          opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }),
          transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1.4] }) }],
        }}
      />
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#fff' }} />
    </View>
  );
}

/* blinking red strip on top of an alert card */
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

export default function Police() {
  const { profile, signOut } = useAuth();
  const insets = useSafeAreaInsets();
  const [junctions, setJunctions] = useState<Junction[]>([]);
  const [junctionId, setJunctionId] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [cleared, setCleared] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);

  const junction = junctions.find((j) => j.id === junctionId) ?? null;

  useEffect(() => {
    (async () => {
      const { data: js } = await supabase.from('junctions').select('*').order('name');
      setJunctions((js as Junction[]) ?? []);
      const { data: st } = await supabase.from('police_status').select('*')
        .eq('user_id', profile!.id).maybeSingle();
      if (st) { setActive(st.active); setJunctionId(st.junction_id); }
    })();
  }, []);

  const loadTrips = useCallback(async () => {
    if (!junctionId) return;
    const { data } = await supabase.from('trips').select('*')
      .eq('status', 'active').contains('junction_ids', [junctionId]);
    setTrips((prev) => {
      const next = (data as Trip[]) ?? [];
      if (next.length > prev.length) Vibration.vibrate([0, 500, 200, 500]);
      return next;
    });
  }, [junctionId]);

  useEffect(() => {
    if (!active || !junctionId) { setTrips([]); return; }
    loadTrips();
    const ch = supabase.channel('trips-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trips' }, () => loadTrips())
      .subscribe();
    const poll = setInterval(loadTrips, 10000); // safety net
    return () => { supabase.removeChannel(ch); clearInterval(poll); };
  }, [active, junctionId, loadTrips]);

  async function setStatus(next: boolean) {
    if (next && !junctionId) return Alert.alert('Select your junction first');
    const { error } = await supabase.from('police_status').upsert({
      user_id: profile!.id, active: next, junction_id: junctionId, updated_at: new Date().toISOString(),
    });
    if (error) return Alert.alert('Error', error.message);
    setActive(next);
  }

  async function markCleared(t: Trip) {
    if (!junctionId) return;
    const { error } = await supabase.from('clearances').upsert(
      { trip_id: t.id, junction_id: junctionId, officer_id: profile!.id },
      { onConflict: 'trip_id,junction_id' }
    );
    if (error) return Alert.alert('Error', error.message);
    setCleared((c) => [...c, t.id]);
  }

  const mapItems: MapItem[] = useMemo(() => {
    const items: MapItem[] = [];
    if (junction) items.push({ lat: junction.lat, lng: junction.lng, label: junction.name, type: 'junction' });
    trips.forEach((t) => {
      if (t.lat != null && t.lng != null)
        items.push({ lat: t.lat, lng: t.lng, label: 'Ambulance', type: 'ambulance' });
    });
    return items;
  }, [junction, trips]);

  const initial = (profile?.full_name || profile?.email || '?').trim().charAt(0).toUpperCase();

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      {!active && <AmbulanceRoad />}

      {/* ---------- header ---------- */}
      <View style={[s.header, { paddingTop: insets.top + 12 }]}>
        <View style={s.headerRow}>
          <View style={s.headerLeft}>
            <View style={s.avatar}><Text style={s.avatarText}>{initial}</Text></View>
            <View style={{ flexShrink: 1 }}>
              <Text style={s.hi}>Traffic Authority</Text>
              <Text style={s.name} numberOfLines={1}>{profile?.full_name || profile?.email}</Text>
            </View>
          </View>
          <Pressable onPress={signOut} style={({ pressed }) => [s.logoutBtn, pressed && { opacity: 0.7 }]}>
            <Text style={s.logout}>Logout</Text>
          </Pressable>
        </View>
      </View>

      {/* ---------- before duty ---------- */}
      {!active ? (
        <View style={{ flex: 1, paddingHorizontal: 18, paddingTop: 18 }}>
          <Text style={s.heading}>Where are you posted?</Text>
          <Text style={s.headingSub}>Pick your junction to receive ambulance alerts for it.</Text>

          <Pressable
            onPress={() => setPickerOpen(true)}
            style={({ pressed }) => [s.selector, !junction && s.selectorEmpty, pressed && { opacity: 0.88 }]}>
            <View style={s.pinBadge}><Text style={{ fontSize: 22 }}>📍</Text></View>
            <View style={{ flex: 1 }}>
              <Text style={s.selLabel}>YOUR POST</Text>
              <Text style={[s.selValue, !junction && { color: C.muted }]} numberOfLines={1}>
                {junction ? junction.name : 'Choose your junction'}
              </Text>
            </View>
            <Text style={s.chev}>▾</Text>
          </Pressable>

          <View style={[s.center, { paddingBottom: 150 }]}>
            <GreenRipple size={150} onPress={() => setStatus(true)} />
            <Text style={s.tapHint}>Tap to go on duty</Text>
          </View>
        </View>
      ) : (
        /* ---------- on duty ---------- */
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: insets.bottom + 28 }}
          showsVerticalScrollIndicator={false}>
          <View style={s.status}>
            <View style={s.statusLeft}>
              <PulseDot />
              <View style={{ flexShrink: 1 }}>
                <Text style={s.statusLabel}>ON DUTY</Text>
                <Text style={s.statusText} numberOfLines={1}>ACTIVE at {junction?.name}</Text>
              </View>
            </View>
            <Pressable onPress={() => setStatus(false)} style={({ pressed }) => [s.offBtn, pressed && { opacity: 0.7 }]}>
              <Text style={s.off}>Go offline</Text>
            </Pressable>
          </View>

          {trips.length === 0 && (
            <View style={s.emptyCard}>
              <View style={s.emptyIconWrap}><Text style={s.emptyIcon}>🛡️</Text></View>
              <Text style={s.emptyTitle}>All clear</Text>
              <Text style={s.empty}>No ambulance approaching. Stay alert.</Text>
            </View>
          )}

          {trips.map((t) => {
            const km = junction && t.lat != null && t.lng != null
              ? distanceKm(t.lat, t.lng, junction.lat, junction.lng) : null;
            const done = cleared.includes(t.id);
            return (
              <View key={t.id} style={s.alert}>
                <BlinkStrip />
                <View style={s.alertTop}>
                  <Text style={s.siren}>🚨</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={s.alertTitle}>AMBULANCE ARRIVING</Text>
                    <Text style={s.alertSub}>CLEAR THE ROAD</Text>
                  </View>
                </View>

                <View style={s.infoPanel}>
                  <View style={s.row}>
                    <Text style={s.alertKey}>Driver</Text>
                    <Text style={s.alertVal}>{t.driver_name}</Text>
                  </View>
                  <View style={s.rowDivider} />
                  <View style={s.row}>
                    <Text style={s.alertKey}>Going to</Text>
                    <Text style={s.alertVal}>{t.destination}</Text>
                  </View>
                </View>

                {km != null && (
                  <View style={s.stats}>
                    <View style={s.stat}>
                      <Text style={s.statNum}>{km.toFixed(1)}</Text>
                      <Text style={s.statUnit}>km away</Text>
                    </View>
                    <View style={s.stat}>
                      <Text style={s.statNum}>~{etaMinutes(km)}</Text>
                      <Text style={s.statUnit}>min ETA</Text>
                    </View>
                  </View>
                )}

                <Pressable
                  style={({ pressed }) => [s.clearBtn, done && s.clearBtnDone, pressed && { opacity: 0.85 }]}
                  onPress={() => markCleared(t)}>
                  <Text style={[s.clearText, done && { color: '#fff' }]}>
                    {done ? '✓ TRAFFIC CLEARED' : 'MARK TRAFFIC CLEARED'}
                  </Text>
                </Pressable>
              </View>
            );
          })}

          <View style={s.mapHeader}>
            <Text style={s.mapTitle}>Live map</Text>
            <View style={s.livePill}>
              <View style={s.liveDot} />
              <Text style={s.liveText}>LIVE</Text>
            </View>
          </View>
          <View style={s.mapWrap}>
            <LiveMap items={mapItems} height={320} />
          </View>
        </ScrollView>
      )}

      {/* ---------- junction picker sheet ---------- */}
      <Modal
        visible={pickerOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setPickerOpen(false)}>
        <View style={s.modalRoot}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPickerOpen(false)} />
          <View style={[s.sheet, { paddingBottom: insets.bottom + 18 }]}>
            <View style={s.handle} />
            <Text style={s.sheetTitle}>Select your junction</Text>
            <Text style={s.sheetSub}>You will get alerts for ambulances passing this area.</Text>
            <ScrollView style={{ maxHeight: 360 }} showsVerticalScrollIndicator={false}>
              {junctions.map((j) => {
                const on = j.id === junctionId;
                return (
                  <Pressable
                    key={j.id}
                    onPress={() => { setJunctionId(j.id); setPickerOpen(false); }}
                    style={({ pressed }) => [s.option, on && s.optionOn, pressed && { opacity: 0.85 }]}>
                    <View style={[s.optIcon, on && s.optIconOn]}><Text style={{ fontSize: 18 }}>🚦</Text></View>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.optName, on && { color: C.maroon }]}>{j.name}</Text>
                      <Text style={s.optSub}>Siren-equipped junction</Text>
                    </View>
                    <View style={[s.radio, on && s.radioOn]}>{on && <Text style={s.tick}>✓</Text>}</View>
                  </Pressable>
                );
              })}
              {junctions.length === 0 && <Text style={s.sheetSub}>No junctions found.</Text>}
            </ScrollView>
          </View>
        </View>
      </Modal>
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

  /* before duty */
  heading: { color: C.maroon, fontSize: 24, fontWeight: '900', marginTop: 8 },
  headingSub: { color: C.muted, fontWeight: '600', marginTop: 4, marginBottom: 16 },
  selector: {
    backgroundColor: '#fff',
    borderRadius: 20,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    elevation: 4,
    borderWidth: 2,
    borderColor: 'transparent',
    shadowColor: C.maroonDark,
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  selectorEmpty: { borderColor: C.maroon, borderStyle: 'dashed' },
  pinBadge: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: C.peach,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selLabel: { color: C.muted, fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  selValue: { color: C.maroon, fontSize: 17, fontWeight: '900', marginTop: 1 },
  chev: { color: C.maroon, fontSize: 18, fontWeight: '900' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tapHint: { color: C.maroon, fontWeight: '800', marginTop: -6, letterSpacing: 0.5 },

  /* on duty */
  status: {
    backgroundColor: C.green,
    borderRadius: 20,
    padding: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    elevation: 4,
  },
  statusLeft: { flexDirection: 'row', alignItems: 'center', gap: 12, flexShrink: 1 },
  statusLabel: { color: 'rgba(255,255,255,0.8)', fontWeight: '800', fontSize: 11, letterSpacing: 1.5 },
  statusText: { color: '#fff', fontWeight: '900', fontSize: 16, flexShrink: 1 },
  offBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  off: { color: '#fff', fontWeight: '800' },

  emptyCard: {
    backgroundColor: '#fff',
    borderRadius: 22,
    padding: 28,
    alignItems: 'center',
    gap: 6,
    elevation: 2,
  },
  emptyIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: C.peach,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyIcon: { fontSize: 30 },
  emptyTitle: { color: C.maroon, fontSize: 20, fontWeight: '900' },
  empty: { color: C.muted, textAlign: 'center', fontWeight: '600' },

  /* alert card */
  alert: { backgroundColor: C.maroon, borderRadius: 22, padding: 18, gap: 14, elevation: 8, overflow: 'hidden' },
  blinkStrip: { position: 'absolute', top: 0, left: 0, right: 0, height: 5, backgroundColor: '#FF5252' },
  alertTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  siren: { fontSize: 34 },
  alertTitle: { color: '#fff', fontWeight: '900', fontSize: 18, letterSpacing: 0.5 },
  alertSub: { color: '#FFB4A8', fontWeight: '900', fontSize: 13, letterSpacing: 2, marginTop: 1 },
  infoPanel: { backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 8 },
  rowDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.18)' },
  alertKey: { color: '#FFD9CC', fontWeight: '700' },
  alertVal: { color: '#fff', fontWeight: '800', flexShrink: 1, textAlign: 'right' },
  stats: { flexDirection: 'row', gap: 12 },
  stat: {
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  statNum: { color: '#fff', fontSize: 26, fontWeight: '900' },
  statUnit: { color: '#FFD9CC', fontSize: 12, fontWeight: '700', letterSpacing: 0.5 },
  clearBtn: { backgroundColor: C.peach, borderRadius: 14, padding: 16, alignItems: 'center' },
  clearBtnDone: { backgroundColor: C.green },
  clearText: { color: C.maroon, fontWeight: '900', letterSpacing: 0.5 },

  /* map */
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
  mapWrap: {
    borderRadius: 22,
    overflow: 'hidden',
    elevation: 3,
    backgroundColor: '#fff',
    borderWidth: 3,
    borderColor: '#fff',
  },

  /* picker sheet */
  modalRoot: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(40,10,16,0.5)' },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  handle: { width: 44, height: 5, borderRadius: 3, backgroundColor: C.peachDark, alignSelf: 'center', marginBottom: 16 },
  sheetTitle: { color: C.maroon, fontSize: 22, fontWeight: '900' },
  sheetSub: { color: C.muted, fontWeight: '600', marginTop: 2, marginBottom: 14 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 16,
    backgroundColor: '#FFF6F0',
    borderWidth: 2,
    borderColor: 'transparent',
    marginBottom: 10,
  },
  optionOn: { backgroundColor: 'rgba(122,15,34,0.07)', borderColor: C.maroon },
  optIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  optIconOn: { backgroundColor: C.peach },
  optName: { color: C.text, fontSize: 16, fontWeight: '800' },
  optSub: { color: C.muted, fontSize: 12, fontWeight: '600', marginTop: 1 },
  radio: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: C.peachDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { backgroundColor: C.maroon, borderColor: C.maroon },
  tick: { color: '#fff', fontSize: 14, fontWeight: '900' },
});