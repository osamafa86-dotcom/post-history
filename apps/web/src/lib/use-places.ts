"use client";
import { useEffect, useState } from "react";
import { browserApi, dataOrThrow } from "./browser-api";
import type { Places } from "./places";

/**
 * القائمة المرجعية للأماكن في الصفحة (ADR 0126): طلب واحد إلى الـBFF يتشاركه كل مكوّن في التبويب، والـBFF يسأل الخادم بوسمه
 * (`If-None-Match`). فشلٌ لا يُحفظ: «أعد المحاولة» يطلبها من جديد.
 */
let shared: Promise<Places> | null = null;
function load(): Promise<Places> {
  shared ??= browserApi().GET("/places").then(dataOrThrow).catch(error => { shared = null; throw error; });
  return shared;
}

export type PlacesState = { places: Places | null; failed: boolean; retry: () => void };
export function usePlaces(enabled = true): PlacesState {
  const [places, setPlaces] = useState<Places | null>(null), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void load().then(data => { if (live) { setPlaces(data); setFailed(false); } }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [enabled, attempt]);
  return { places, failed, retry: () => { setFailed(false); setAttempt(n => n + 1); } };
}
