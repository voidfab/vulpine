import type { ParticipantParty } from './types';

/** Original static portraits, not a renderer or an indication that media is active. */
export function PresencePlaceholder({ party }: { party: ParticipantParty }) {
  return <svg className="erosPresencePlaceholder" data-presence-placeholder={party} viewBox="0 0 128 128" width="128" height="128" aria-hidden="true" focusable="false">
    <path className="erosPlaceholderPlane" d="M0 0H128V128H0Z" />
    {party === 'assistant' ? <g>
      <path className="erosPlaceholderBody" d="M19 17L48 36H80L109 17L100 82L64 112L28 82Z" />
      <path className="erosPlaceholderCut" d="M30 33L47 47H34ZM98 33L81 47H94Z" />
      <path className="erosPlaceholderFace" d="M28 65L52 75L64 103L34 83ZM100 65L76 75L64 103L94 83Z" />
      <path className="erosPlaceholderCut" d="M38 56H50L47 63H41ZM90 56H78L81 63H87ZM58 84H70L64 92Z" />
    </g> : <g>
      <path className="erosPlaceholderBody" d="M18 115L30 94L51 83H77L98 94L110 115Z" />
      <path className="erosPlaceholderFace" d="M54 70H74V88L64 97L54 88Z" />
      <path className="erosPlaceholderBody" d="M49 20H79L89 33V62L77 78H51L39 62V33Z" />
      <path className="erosPlaceholderFace" d="M49 34H79V61L72 70H56L49 61Z" />
      <path className="erosPlaceholderCut" d="M46 87L64 102L82 87L78 106H50Z" />
    </g>}
  </svg>;
}
