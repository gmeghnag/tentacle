import { useLayoutEffect, useRef, useState } from "react";
import { quantizeWidth } from "../visual-web.ts";

/**
 * The measured width of the element the ref is put on, in 8 px steps
 * (`quantizeWidth`): a window drag re-lays-out a chart or a diagram per step,
 * never per pixel. `initial` (tests, and any server render) is the width until
 * the first measure; 0 means «not measured yet».
 */
export function useColumnWidth(initial = 0) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(quantizeWidth(initial));
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const read = () => setWidth(quantizeWidth(el.getBoundingClientRect().width));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width } as const;
}
