import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Review } from '../../src/review';
export default function ReviewPage() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  return <Review key={sessionId} id={sessionId} />;
}
