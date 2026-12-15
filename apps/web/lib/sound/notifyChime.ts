'use client'

/**
 * A short, soft two-note chime made with the Web Audio API: no audio file, nothing to license or load.
 * Browsers only allow sound after the person has interacted with the page, so the AudioContext is
 * unlocked on the first click / key press. Muted when localStorage['oni:notify-sound'] === 'off'.
 */
let ctx: AudioContext | null = null
let lastPlayed = 0

function context(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const AC = window.AudioContext || (window as any).webkitAudioContext
  if (!AC) return null
  if (!ctx) ctx = new AC()
  return ctx
}

/** Call once on mount: unlocks audio on the person's first interaction with the page */
export function armNotifyChime(): () => void {
  const unlock = () => { const c = context(); if (c && c.state === 'suspended') void c.resume() }
  window.addEventListener('pointerdown', unlock, { once: true })
  window.addEventListener('keydown', unlock, { once: true })
  return () => {
    window.removeEventListener('pointerdown', unlock)
    window.removeEventListener('keydown', unlock)
  }
}

export function isNotifySoundOn(): boolean {
  try { return localStorage.getItem('oni:notify-sound') !== 'off' } catch { return true }
}

export function playNotifyChime() {
  if (!isNotifySoundOn()) return
  const now = Date.now()
  if (now - lastPlayed < 1500) return // several notices at once: one chime
  const c = context()
  if (!c || c.state !== 'running') return
  lastPlayed = now
  const t0 = c.currentTime + 0.01
  const master = c.createGain()
  master.gain.value = 0.25
  master.connect(c.destination)
  // Two bell-like notes, a major sixth apart (E6 → C#7), each with a quick attack and soft decay
  const notes: Array<[number, number]> = [[1318.5, 0], [2217.5, 0.11]]
  for (const [freq, delay] of notes) {
    const start = t0 + delay
    for (const [mult, level] of [[1, 1], [2, 0.18]] as const) {
      const osc = c.createOscillator()
      const g = c.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq * mult
      g.gain.setValueAtTime(0.0001, start)
      g.gain.exponentialRampToValueAtTime(level, start + 0.012)
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.42)
      osc.connect(g).connect(master)
      osc.start(start)
      osc.stop(start + 0.45)
    }
  }
}
