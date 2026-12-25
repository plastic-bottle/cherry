// Small line icons in Iris's style: a 16×16 path stroked in the current color.

export const ICONS = {
  file: "M4 1.75h5.25L12.5 5v9.25H4z M9 1.75V5.25h3.5",
  folder: "M1.75 4.25v8.5h12.5v-7H7.5L6 4.25z",
  page: "M3.5 1.75h9v12.5h-9z M5.5 5h5 M5.5 7.5h5 M5.5 10h3",
  link: "M6.75 9.25l2.5-2.5 M7.5 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1 M8.5 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l1-1",
  guide: "M2.5 3.25c2-1 4-1 5.5.5v9.5c-1.5-1.5-3.5-1.5-5.5-.5z M13.5 3.25c-2-1-4-1-5.5.5v9.5c1.5-1.5 3.5-1.5 5.5-.5z",
  check: "M2.5 3.5h11 M2.5 8h11 M2.5 12.5h7",
  split: "M2 2.75h12v10.5H2z M8 2.75v10.5",
  close: "M4 4l8 8 M12 4l-8 8",
  side: "M2 2.75h12v10.5H2z M9.5 2.75v10.5 M11 6.5l1.5 1.5L11 9.5",
  external: "M9 2.5h4.5V7 M13.5 2.5 7.5 8.5 M11.5 9.5v4h-9v-9h4",
  sync: "M13 3v3.5H9.5 M3 13V9.5h3.5 M12.6 6.5A5 5 0 0 0 3.6 5 M3.4 9.5a5 5 0 0 0 9 1.5",
  plus: "M8 3v10 M3 8h10",
  eye: "M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z M8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
  eyeOff: "M2 2l12 12 M6.5 3.75A6.5 6.5 0 0 1 8 3.5c4 0 6.5 4.5 6.5 4.5a12 12 0 0 1-1.75 2.25 M10.25 12A6 6 0 0 1 8 12.5C4 12.5 1.5 8 1.5 8a12 12 0 0 1 2.5-3",
  video: "M1.75 4.25h8.5v7.5h-8.5z M10.25 7l4-2.25v6.5l-4-2.25",
  image: "M2 2.75h12v10.5H2z M2 11l3.5-3.5 3 3 2-2L14 12 M10.5 5.75a1 1 0 1 1 0 .01",
  slides: "M2 2.75h12v8.5H2z M8 11.25v2.5 M5.5 13.75h5",
  pencil: "M10.5 2.5l3 3-8 8H2.5v-3z",
  trash: "M2.5 4h11 M6 4V2.5h4V4 M3.75 4l.75 9.5h7l.75-9.5 M6.5 6.5v4.5 M9.5 6.5v4.5",
  archive: "M1.75 2.75h12.5v3H1.75z M2.75 5.75v7.5h10.5v-7.5 M6.5 8.5h3",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 14, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className ?? ""}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Chevron({ open, size = 12 }: { open: boolean; size?: number }) {
  return (
    <svg className={`chevron ${open ? "down" : ""}`} width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
