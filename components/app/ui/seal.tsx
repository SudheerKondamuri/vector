import { memo } from "react";
import { sealPaths } from "@/lib/app-data/seal";

/** The seal of an agreement. Without a fingerprint the text can still change, so there is only an empty place for it. */
export const Seal = memo(function Seal({ print, size, wires = size < 30 ? 1 : size < 50 ? 3 : 5, className = "" }: { print: string | null; size: number; wires?: number; className?: string }) {
  const half = size / 2;
  return (
    <svg className={`seal ${className}`} data-print={print ?? undefined} data-open={!print || undefined} data-small={size < 40 || undefined} width={size} height={size} viewBox={`${-half} ${-half} ${size} ${size}`} aria-hidden="true">
      {print ? sealPaths(print, size, wires).map((d, index) => <path key={index} d={d} />) : <circle r={half - 1.5} />}
    </svg>
  );
});
