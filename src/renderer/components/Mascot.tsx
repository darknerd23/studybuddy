/** 学习端吉祥物：戴学士帽的蓝色小书灵（纯 SVG，无外部资源） */
export function Mascot(): React.ReactElement {
  return (
    <svg className="child-mascot" viewBox="0 0 160 160" role="img" aria-label="学习小助手">
      <defs>
        <linearGradient id="mascotBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8fc1ff" />
          <stop offset="1" stopColor="#3d8bfd" />
        </linearGradient>
      </defs>
      <circle cx="80" cy="82" r="68" fill="#ffffff" opacity="0.8" />
      <circle cx="80" cy="84" r="54" fill="url(#mascotBody)" />
      <ellipse cx="62" cy="76" rx="7.5" ry="9.5" fill="#ffffff" />
      <ellipse cx="98" cy="76" rx="7.5" ry="9.5" fill="#ffffff" />
      <circle cx="64.5" cy="78" r="3.6" fill="#1f2d52" />
      <circle cx="95.5" cy="78" r="3.6" fill="#1f2d52" />
      <circle cx="65.8" cy="76.6" r="1.2" fill="#ffffff" />
      <circle cx="96.8" cy="76.6" r="1.2" fill="#ffffff" />
      <ellipse cx="80" cy="92" rx="8" ry="5" fill="#ffd9a0" />
      <path d="M67 103 Q80 114 93 103" stroke="#ffffff" strokeWidth="4.5" strokeLinecap="round" fill="none" />
      <circle cx="45" cy="92" r="7" fill="#ffb3b3" opacity="0.85" />
      <circle cx="115" cy="92" r="7" fill="#ffb3b3" opacity="0.85" />
      <path d="M56 40 L80 28 L104 40 L80 52 Z" fill="#ffb224" />
      <rect x="72" y="44" width="16" height="14" rx="4" fill="#ffb224" />
      <path d="M102 40 L102 58" stroke="#ffb224" strokeWidth="3" strokeLinecap="round" />
      <circle cx="102" cy="61" r="4" fill="#ffb224" />
    </svg>
  )
}