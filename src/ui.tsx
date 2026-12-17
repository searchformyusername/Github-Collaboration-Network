import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Boxes, ArrowUpRight, X } from 'lucide-react'
import type { Person } from '../lib/graph.ts'
export const source = 'https://github.com/searchformyusername/Github-Collaboration-Network'
export const avatar = (p: Person, size = 128) =>
  'https://avatars.githubusercontent.com/u/' + p.id + '?s=' + size + '&v=4'
export const label = { mutual: 'Mutual', follower: 'Follower', following: 'Following' }
export const filters = ['mutual', 'following', 'follower'] as const
export function Avatar({ person, size = 36 }: { person: Person; size?: number }) {
  const [bad, setBad] = useState(false)
  return (
    <span
      className="avatar"
      title={person.login}
      style={{ width: size, height: size, fontSize: size * 0.38 }}
    >
      {person.login[0].toUpperCase()}
      {!bad && (
        <img
          loading="lazy"
          src={avatar(person)}
          referrerPolicy="no-referrer"
          alt=""
          onError={() => setBad(true)}
        />
      )}
    </span>
  )
}
export function Modal({
  children,
  close,
  heading,
  wide = false,
}: {
  children: ReactNode
  close: () => void
  heading: string
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    const old = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = old
      el.close()
    }
  }, [])
  return (
    <dialog
      className={wide ? 'wide' : ''}
      ref={ref}
      aria-label={heading}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialogInner">
        <div className="row modalTitle">
          <h2>{heading}</h2>
          <button className="icon" aria-label="Close dialog" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function UserLink({ login }: { login: string }) {
  return (
    <a className="inline" href={'https://github.com/' + login} target="_blank" rel="noreferrer">
      @{login}
      <ArrowUpRight size={14} />
    </a>
  )
}
export function Github({ size = 20 }: { size?: number }) {
  return (
    <svg fill="currentColor" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 .7A11.55 11.55 0 0 0 8.35 23.2c.58.11.79-.25.79-.56v-2.15c-3.22.7-3.9-1.37-3.9-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.78 1.19 1.78 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.57-.29-5.28-1.29-5.28-5.72 0-1.27.45-2.3 1.19-3.12-.12-.3-.51-1.48.12-3.08 0 0 .97-.31 3.18 1.19a10.96 10.96 0 0 1 5.79 0C17.12 5.08 18.1 5.4 18.1 5.4c.63 1.6.23 2.78.11 3.08.74.82 1.19 1.85 1.19 3.12 0 4.44-2.71 5.42-5.29 5.71.42.36.79 1.06.79 2.14v3.19c0 .31.21.68.8.56A11.55 11.55 0 0 0 12 .7Z" />
    </svg>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <Boxes size={28} />
      {children}
    </div>
  )
}
