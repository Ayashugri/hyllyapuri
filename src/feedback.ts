// Lyhyt äänimerkki ja värinä, kun viivakoodi on luettu.
// AudioContext pitää avata käyttäjän painalluksesta (kirjautuminen), muuten selain estää äänen.

let audio: AudioContext | null = null;

export function unlockAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
  } catch {
    audio = null;
  }
}

export function signalScan(found: boolean) {
  try {
    navigator.vibrate?.(found ? 50 : [40, 60, 40]);
  } catch {
    // värinä ei ole käytettävissä
  }
  if (!audio || audio.state !== "running") return;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.frequency.value = found ? 1250 : 320;
  gain.gain.setValueAtTime(0.12, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.14);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start();
  oscillator.stop(audio.currentTime + 0.15);
}
