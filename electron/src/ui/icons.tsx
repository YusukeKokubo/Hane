// バーと一覧で使う小さな線の絵。Swift 版の SF Symbols に似せて、線の色は文字の色に従う。
import type { JSX } from '@solidjs/web';

function Svg(props: { size?: number; children: JSX.Element }) {
  return (
    <svg class="icon" width={props.size ?? 16} height={props.size ?? 16} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={1.3} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {props.children}
    </svg>
  );
}

export const GlobeIcon = () => (
  <Svg>
    <circle cx="8" cy="8" r="6.3" />
    <ellipse cx="8" cy="8" rx="2.7" ry="6.3" />
    <path d="M1.9 6h12.2M1.9 10h12.2" />
  </Svg>
);

export const ChevronDownIcon = () => (
  <Svg size={9}>
    <path d="M3 6l5 5 5-5" stroke-width={2.2} />
  </Svg>
);

export const StackIcon = () => (
  <Svg>
    <rect x="2" y="5.5" width="12" height="8" rx="1.5" />
    <path d="M4 3.5h8M5.5 1.8h5" />
  </Svg>
);

export const GridIcon = () => (
  <Svg>
    <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1" />
    <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1" />
    <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1" />
    <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1" />
  </Svg>
);

export const XIcon = () => (
  <Svg size={9}>
    <path d="M3 3l10 10M13 3L3 13" stroke-width={2} />
  </Svg>
);

export const PlusIcon = () => (
  <Svg size={14}>
    <path d="M8 2.5v11M2.5 8h11" stroke-width={1.6} />
  </Svg>
);

export const CheckIcon = () => (
  <Svg size={11}>
    <path d="M2.5 8.5l3.5 3.5 7.5-8" stroke-width={2.2} />
  </Svg>
);

export const NewStackIcon = () => (
  <Svg>
    <rect x="1.8" y="4.5" width="9.5" height="9" rx="1.5" />
    <path d="M4 2.5h7.5a2 2 0 0 1 2 2V11M6.5 7v4M4.5 9h4" />
  </Svg>
);

export const PlusSquareIcon = () => (
  <Svg>
    <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2" />
    <path d="M8 5v6M5 8h6" />
  </Svg>
);

export const PinIcon = (props: { off?: boolean }) => (
  <Svg>
    <path d="M6 2h4l-.6 4 2.6 2.5H4L6.6 6 6 2zM8 8.5V14" />
    {props.off && <path d="M2.5 2.5l11 11" />}
  </Svg>
);

export const PencilIcon = () => (
  <Svg>
    <path d="M10.5 2.5l3 3L6 13H3v-3l7.5-7.5zM9 4l3 3" />
  </Svg>
);

export const UngroupIcon = () => (
  <Svg>
    <rect x="2" y="5.5" width="12" height="8" rx="1.5" />
    <path d="M4 3.5h8M6 9.5h4" />
  </Svg>
);

export const PersonIcon = () => (
  <Svg size={14}>
    <circle cx="8" cy="8" r="6.3" />
    <circle cx="8" cy="6.5" r="2.2" />
    <path d="M4 12.8c1-1.6 2.4-2.3 4-2.3s3 .7 4 2.3" />
  </Svg>
);
