import reamaze from '../../assets/tools/reamaze.png'
import redtrack from '../../assets/tools/redtrack.png'
import type { Role } from './model'

// The logos are the tools' own site icons (redtrack.io, reamaze.com), saved small in src/assets/tools.
const LOGO: Record<Exclude<Role, 'Master'>, string> = { RedTrack: redtrack, 'Re:amaze': reamaze }

export const ROLE_SAYS: Record<Role, string> = {
  Master: 'Master profile: Media Ops acts as this profile',
  RedTrack: 'RedTrack uses this profile',
  'Re:amaze': 'Re:amaze uses this profile',
}

// What a profile is used for, as a small logo: Media Ops' own "M" for the Master Profile (the same mark as the
// sidebar), and the tool's logo for RedTrack and Re:amaze.
export function RoleMark({ role, className = 'size-[18px]' }: { role: Role; className?: string }) {
  if (role === 'Master') {
    return (
      <span data-role={role} role="img" aria-label={ROLE_SAYS[role]} className={`${className} inline-flex shrink-0 items-center justify-center rounded-[5px] bg-blue-700 text-[11px] leading-none font-semibold text-white`}>
        M
      </span>
    )
  }
  return <img data-role={role} src={LOGO[role]} alt={ROLE_SAYS[role]} className={`${className} shrink-0 object-contain`} />
}
