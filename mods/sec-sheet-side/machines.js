export const LOCAL_KEY = "__local__";
export const machineOf = address => (typeof address === "string" && address.includes("/") ? address.split("/")[0] : null);
export const machineKey = machine => machine ?? LOCAL_KEY;
export const machineLabel = machine => machine ?? "Local";
export const machineGlyph = machine => (machine ? "server" : "monitor");

export const withAlpha = (hex, alpha) => (typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex);

// Local uses cool cyan (ansi6); remote machines get deterministic distinct theme colors.
export function machineTone(t, machine, knownRemotes = []) {
  if (!machine) return t.ansi6;
  const palette = [t.ansi3, t.ansi5, t.ansi2, t.ansi1, t.ansi4];
  const index = knownRemotes.indexOf(machine);
  if (index >= 0) return palette[index % palette.length];
  let hash = 0;
  for (let i = 0; i < machine.length; i++) hash = (hash * 31 + machine.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}
