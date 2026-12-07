import React from 'react';
import Feather from '@expo/vector-icons/Feather';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  TextInput,
  StyleSheet,
  Platform,
  Image,
  type ImageSourcePropType,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
export const color = {
  paper: '#F6F3EC',
  card: '#FCFBF7',
  ink: '#1F2421',
  muted: '#59615C',
  line: '#E6DFD3',
  green: '#1F4E3D',
  soft: '#E6F0EC',
  red: '#C84B3B',
};
export const serif = Platform.select({ ios: 'Georgia', android: 'serif', web: 'Georgia, serif' });
export const pictures: Record<string, ImageSourcePropType> = {
  milo: require('../assets/milo.jpg'),
  iris: require('../assets/iris.jpg'),
  leo: require('../assets/leo.jpg'),
  andy: require('../assets/andy.jpg'),
  tom: require('../assets/tom.jpg'),
  maya: require('../assets/maya.jpg'),
};
export function Avatar({ id, name, size = 70 }: { id: string; name: string; size?: number }) {
  const style = {
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: id === 'iris' ? '#e7c5ae' : id === 'leo' ? '#d9c894' : '#c6d9c6',
  };
  return pictures[id] ? (
    <Image accessible={false} source={pictures[id]} style={style} />
  ) : (
    <View style={[style, { alignItems: 'center', justifyContent: 'center' }]}>
      <Text style={{ color: color.ink, fontFamily: serif, fontSize: size * 0.52 }}>{name.slice(0, 1)}</Text>
    </View>
  );
}
export const ScrollToRow = React.createContext<(row: View) => void>(() => {});
export function Page({
  children,
  wide = false,
  fill = false,
  footer,
}: React.PropsWithChildren<{ wide?: boolean; fill?: boolean; footer?: React.ReactNode }>) {
  const scroll = React.useRef<ScrollView>(null),
    content = React.useRef<View>(null);
  const reveal = React.useCallback((row: View) => {
    if (Platform.OS === 'web') {
      (row as unknown as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    if (content.current)
      row.measureLayout(content.current, (_x, y) => scroll.current?.scrollTo({ y, animated: true }));
  }, []);
  return (
    <SafeAreaView style={s.safe}>
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[s.scroll, fill && { flexGrow: 1 }]}
      >
        <View
          ref={content}
          collapsable={false}
          style={[s.page, wide && { maxWidth: 1080 }, fill && { flexGrow: 1 }]}
        >
          <ScrollToRow.Provider value={reveal}>{children}</ScrollToRow.Provider>
        </View>
      </ScrollView>
      {footer}
    </SafeAreaView>
  );
}
export type IconName = React.ComponentProps<typeof Feather>['name'];
export function Icon({
  name,
  size = 20,
  tint = color.ink,
}: {
  name: IconName;
  size?: number;
  tint?: string;
}) {
  return <Feather name={name} size={size} color={tint} accessible={false} />;
}
export function IconAction({
  label,
  icon,
  onPress,
  primary = false,
}: {
  label: string;
  icon: IconName;
  onPress: () => void;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 22,
        backgroundColor: primary ? color.green : pressed ? color.line : color.soft,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Icon name={icon} size={18} tint={primary ? 'white' : color.green} />
    </Pressable>
  );
}
export function Back({ onPress, label = '通讯录' }: { onPress: () => void; label?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'返回' + label}
      onPress={onPress}
      style={({ pressed }) => [
        s.row,
        { alignSelf: 'flex-start', minHeight: 44, gap: 5, opacity: pressed ? 0.65 : 1 },
      ]}
    >
      <Icon name="chevron-left" size={18} />
      <Txt small>{label}</Txt>
    </Pressable>
  );
}
export function Title({ children }: React.PropsWithChildren) {
  return (
    <Text accessibilityRole="header" style={s.title}>
      {children}
    </Text>
  );
}
export function Txt({ children, small = false }: React.PropsWithChildren<{ small?: boolean }>) {
  return <Text style={small ? s.small : s.text}>{children}</Text>;
}
export function Act({
  label,
  accessibilityLabel,
  onPress,
  kind = 'soft',
  disabled = false,
}: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  kind?: 'soft' | 'primary' | 'end';
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.btn,
        kind === 'primary' ? s.primary : kind === 'end' ? s.end : s.softBtn,
        { opacity: disabled ? 0.52 : pressed ? 0.76 : 1 },
      ]}
    >
      <Text style={[s.buttonText, kind !== 'soft' && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}
export function Field({
  label,
  value,
  onChange,
  secret = false,
  multi = false,
  placeholder,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
  secret?: boolean;
  multi?: boolean;
  placeholder?: string;
  inputMode?: 'text' | 'url';
}) {
  return (
    <View style={{ gap: 4 }}>
      <Txt small>{label}</Txt>
      <TextInput
        accessibilityLabel={label}
        style={[s.input, multi && { minHeight: 80 }]}
        value={value}
        onChangeText={onChange}
        inputMode={inputMode}
        secureTextEntry={secret}
        multiline={multi}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={placeholder}
        placeholderTextColor="#768477"
      />
    </View>
  );
}
export const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.paper },
  scroll: { alignItems: 'center', paddingHorizontal: 16, paddingTop: 22, paddingBottom: 44 },
  page: { width: '100%', maxWidth: 640, gap: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  card: {
    backgroundColor: color.card,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: 16,
    padding: 20,
    gap: 12,
  },
  title: { color: color.ink, fontSize: 22, lineHeight: 29, fontWeight: '600' },
  headline: { color: color.ink, fontSize: 19, fontWeight: '600' },
  text: { color: color.ink, fontSize: 15, lineHeight: 23 },
  small: { color: color.muted, fontSize: 13, lineHeight: 20 },
  btn: {
    alignSelf: 'flex-start',
    minHeight: 48,
    paddingHorizontal: 17,
    paddingVertical: 10,
    borderRadius: 24,
    justifyContent: 'center',
  },
  buttonText: { fontSize: 14, fontWeight: '600', color: color.ink },
  primary: { backgroundColor: color.green },
  end: { backgroundColor: color.red },
  softBtn: { backgroundColor: color.soft },
  input: {
    color: color.ink,
    fontSize: 15,
    minHeight: 44,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 9,
    backgroundColor: '#fff',
    borderColor: color.line,
    borderWidth: 1,
  },
  notice: { color: '#844931', fontSize: 14, lineHeight: 21 },
});
