const paths: Record<string, string> = {
  devices: '<rect x="2" y="4" width="14" height="11" rx="1.5"/><path d="M6 19h6m-3-4v4"/><rect x="15" y="9" width="7" height="12" rx="1.5"/>',
  cinema: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5"/>',
  sculpt: '<path d="m6 11 3 2V6a1.25 1.25 0 0 1 2.5 0v5-7a1.25 1.25 0 0 1 2.5 0v7-5.5a1.25 1.25 0 0 1 2.5 0V12 8a1.25 1.25 0 0 1 2.5 0v7c0 4-2.4 6-5.6 6-2.1 0-3.5-.8-4.9-2.7l-4-5.6c-.9-1.5.3-2.6 1.5-1.7Z"/>',
  fragment: '<path d="m4 5 5-2 2 4-5 2zm10 0 5 1-1 5-4-2zM4 14l6-3 1 7-5 2zm11-1 6 1-3 6-4-3z"/>',
  suspend: '<path d="m3 11 9-6 9 6-9 6zM3 16l9 6 9-6M8 4l4-2 4 2"/>',
  gesture: '<path d="M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4"/><path d="m7.5 12 2.5 2V8a1 1 0 0 1 2 0v4-5a1 1 0 0 1 2 0v5-3a1 1 0 0 1 2 0v3a1 1 0 0 1 2 0v2c0 3-1.5 4.5-4.2 4.5-1.8 0-2.8-.7-3.8-2l-2.5-3.3c-.6-.9-.3-1.5 0-1.2Z"/>',
  sound: '<path d="M3 10h4l5-4v12l-5-4H3zM16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/>',
  mute: '<path d="M3 10h4l5-4v12l-5-4H3zM17 9l5 6m0-6-5 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v1"/>',
  reset: '<path d="M4 11a8 8 0 1 1 1.4 6M4 5v6h6"/>',
  cursor: '<path d="m5 3 13 10-7 1-3.2 6z"/>',
  tilt: '<rect x="7" y="3" width="10" height="18" rx="2" transform="rotate(14 12 12)"/><path d="M10 17.5h2"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V4H4v13h4"/>',
  replay: '<path d="M4 10a8 8 0 1 1 1 7M4 4v6h6"/><path d="m11 9 5 3-5 3z"/>',
  play: '<path d="m8 4 12 8-12 8z"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  manual: '<rect x="4" y="3.5" width="16" height="17" rx="1.5"/><path d="M8 8h8M8 12h8M8 16h5"/>'
}
export function icon(name: string, size=18) {
  return '<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">'+paths[name]+'</svg>'
}
