// Adapted from beui.dev/components/motion/{button,input}. See adjacent LICENSE.
import { clsx } from 'clsx'
import { motion, useReducedMotion, type HTMLMotionProps } from 'motion/react'
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react'

type ButtonProps = Omit<HTMLMotionProps<'button'>, 'children'> & {
  variant?: 'primary' | 'soft' | 'outline' | 'ghost' | 'danger'
  size?: 'sm' | 'md' | 'icon'
  children?: ReactNode
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', className, children, ...rest }, ref,
) {
  const reduce = useReducedMotion()
  return <motion.button type="button" ref={ref}
    whileTap={reduce || rest.disabled ? undefined : { scale: size === 'icon' ? 0.92 : 0.975 }}
    transition={{ type: 'spring', stiffness: 500, damping: 30, mass: 0.6 }}
    className={clsx('btn', 'btn-' + variant, 'btn-' + size, className)} {...rest}>
    {children}
  </motion.button>
})

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  label?: string
  onChange?: (value: string) => void
  leftIcon?: ReactNode
  rightIcon?: ReactNode
  error?: string
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, onChange, leftIcon, rightIcon, className, id: idProp, error, ...rest }, ref,
) {
  const autoId = useId()
  const id = idProp ?? autoId
  const reduce = useReducedMotion()
  return <div className={clsx('field', className)}>
    {label && <label htmlFor={id}>{label}</label>}
    <motion.div className="field-box" data-state={error ? 'error' : undefined}
      animate={error && !reduce ? { x: [0, -6, 6, -4, 4, -2, 0] } : { x: 0 }}
      transition={{ duration: 0.35 }}>
      {leftIcon}
      <input ref={ref} id={id} aria-invalid={Boolean(error)} aria-describedby={error ? id + '-error' : undefined}
        {...rest} onChange={event => onChange?.(event.target.value)} />
      {rightIcon}
    </motion.div>
    {error && <span role="alert" className="error" id={id + '-error'}>{error}</span>}
  </div>
})
