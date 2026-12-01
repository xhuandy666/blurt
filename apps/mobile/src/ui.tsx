import React from 'react';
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
  paper: '#f7f6ef',
  card: '#fffef8',
  ink: '#203e34',
  muted: '#52675b',
  line: '#cdd6c9',
  green: '#24533e',
  soft: '#e5eddf',
  red: '#994b3d',
};
export const serif = Platform.select({ ios: 'Georgia', android: 'serif', web: 'Georgia, serif' });
const pictures: Record<string, ImageSourcePropType> = {
  milo: require('../assets/milo.jpg'),
  iris: require('../assets/iris.jpg'),
  leo: require('../assets/leo.jpg'),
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
export function Page({ children }: React.PropsWithChildren) {
  return (
    <SafeAreaView style={s.safe}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.scroll}>
        <View style={s.page}>{children}</View>
      </ScrollView>
    </SafeAreaView>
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
  onPress,
  kind = 'soft',
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  kind?: 'soft' | 'primary' | 'end';
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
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
  scroll: { alignItems: 'center', paddingHorizontal: 18, paddingTop: 22, paddingBottom: 44 },
  page: { width: '100%', maxWidth: 640, gap: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  card: {
    backgroundColor: color.card,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: 20,
    padding: 18,
    gap: 12,
  },
  title: { color: color.ink, fontFamily: serif, fontSize: 33, lineHeight: 43 },
  headline: { color: color.ink, fontSize: 19, fontWeight: '600' },
  text: { color: color.ink, fontSize: 15, lineHeight: 23 },
  small: { color: color.muted, fontSize: 13, lineHeight: 20 },
  btn: {
    alignSelf: 'flex-start',
    minHeight: 42,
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
