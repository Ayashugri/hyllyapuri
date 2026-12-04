// Julkinen kokeiluversio: kirjautumissivulla näytetään demon PIN-koodi.
// Asetetaan käännösvaiheessa (VITE_DEMO=1, ks. netlify.toml).
export const DEMO = import.meta.env.VITE_DEMO === "1";
