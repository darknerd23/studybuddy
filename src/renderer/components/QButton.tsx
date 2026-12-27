import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

type Variant = 'primary' | 'sun' | 'mint' | 'coral' | 'lilac' | 'ghost'
type Size = 'xl' | 'lg' | 'md' | 'sm'

export interface QButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  icon?: ReactNode
  children: ReactNode
}

/** 3D Q 版按钮：样式全部在 qbutton.css，按下/悬停的 3D 反馈由 CSS 完成 */
export const QButton = forwardRef<HTMLButtonElement, QButtonProps>(function QButton(
  { variant = 'primary', size = 'md', icon, children, className = '', type = 'button', ...rest },
  ref
) {
  const cls = ['qbtn', `qbtn--${variant}`, `qbtn--${size}`, className].filter(Boolean).join(' ')
  return (
    <button ref={ref} type={type} className={cls} {...rest}>
      {icon ? <span className="qbtn__icon">{icon}</span> : null}
      <span>{children}</span>
    </button>
  )
})