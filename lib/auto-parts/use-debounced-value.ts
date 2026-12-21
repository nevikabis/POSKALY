"use client";

import { useEffect, useState } from "react";

/** A value that follows `value` after it has stood still for `ms`: a search box that reads the server once the typing pauses. */
export function useDebouncedValue<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
