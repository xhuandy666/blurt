import React, { useEffect } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { AppProvider } from '../src/state';
export default function Layout() {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    document.title = 'VoiceMate · 口语伙伴';
    const links = [
      ['manifest', '/manifest.webmanifest'],
      ['apple-touch-icon', '/icon-192.png'],
    ].map(([rel, href]) => {
      const el = document.createElement('link');
      el.rel = rel;
      el.href = href;
      document.head.append(el);
      return el;
    });
    return () => links.forEach((el) => el.remove());
  }, []);
  return (
    <AppProvider>
      <Stack
        screenOptions={{
          headerShown: false,
          animation: 'none',
          contentStyle: { backgroundColor: '#f7f6ef' },
        }}
      />
    </AppProvider>
  );
}
