// A Brief is the architectural programme: storeys, rooms and their target areas.
// It can come from the offline parser below or from the optional AI endpoint;
// either way the deterministic generator turns it into an editable model.
import { z } from 'zod';

export const RoomUseSchema = z.enum(['living', 'sleeping', 'wet', 'service', 'circulation', 'work', 'retail', 'outdoor']);

export const BriefSchema = z.object({
  name: z.string().describe('Short project name, e.g. "Courtyard house"'),
  footprint: z
    .object({ width: z.number().describe('East-west, metres'), depth: z.number().describe('North-south, metres') })
    .nullable()
    .describe('Building footprint if the brief fixes it, otherwise null'),
  levels: z
    .array(
      z.object({
        name: z.string(),
        rooms: z.array(
          z.object({
            name: z.string(),
            area: z.number().describe('Target net area, square metres'),
            use: RoomUseSchema,
          }),
        ),
      }),
    )
    .describe('Lowest level first'),
});
export type Brief = z.infer<typeof BriefSchema>;
type R = Brief['levels'][number]['rooms'][number];

const WORDS: Record<string, number> = { one: 1, single: 1, two: 2, double: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const num = (s: string | undefined) => (s ? (WORDS[s.toLowerCase()] ?? Number(s)) : undefined);
const N = '(\\d+|one|single|two|double|three|four|five|six|seven|eight)';

/** Offline, deterministic brief parser. Deliberately simple; the AI endpoint is the smart path. */
export function parseBrief(text: string): Brief {
  const t = text.toLowerCase();
  const storeys = Math.min(8, Math.max(1, num(t.match(new RegExp(`${N}[\\s-]*(?:storey|story|stories|storeys|floors?|levels?)`))?.[1]) ?? (/(bungalow|single[- ]level|cabin)/.test(t) ? 1 : 2)));
  const beds = num(t.match(new RegExp(`${N}[\\s-]*(?:bed(?:room)?s?)\\b`))?.[1]);
  const baths = num(t.match(new RegExp(`${N}[\\s-]*(?:bath(?:room)?s?)\\b`))?.[1]);
  const fp = t.match(/(\d+(?:\.\d+)?)\s*(?:m)?\s*[x×]\s*(\d+(?:\.\d+)?)\s*m\b/);
  const sqm = t.match(/(\d+(?:\.\d+)?)\s*(?:m2|m²|sqm|sq\.? ?m\b|square met)/);
  const sqft = t.match(/(\d[\d,]*)\s*(?:sq\.? ?ft|square f(?:ee|oo)t|sf\b)/);
  const gross = sqm ? Number(sqm[1]) : sqft ? Number(sqft[1].replace(/,/g, '')) * 0.0929 : undefined;
  const mixed = /mixed[- ]use|shop|retail|caf[eé]|restaurant/.test(t);
  const office = /office|workspace|co-?working/.test(t);
  const residential = /residen|apartment|flat|home|dwelling/.test(t);
  const name = text.trim().split(/[.,\n]/)[0].slice(0, 60) || 'New building';

  const levels: Brief['levels'] = [];
  const lvlName = (i: number) => (i === 0 ? 'Ground floor' : `Level ${i}`);

  if (mixed || (office && !beds)) {
    for (let i = 0; i < storeys; i++) {
      const rooms: R[] = [];
      if (i === 0 && mixed) {
        rooms.push({ name: 'Retail', area: 70, use: 'retail' }, { name: 'Back of house', area: 10, use: 'service' }, { name: 'WC', area: 3, use: 'wet' }, { name: 'Entrance lobby', area: 10, use: 'circulation' }, { name: 'Bin store', area: 5, use: 'service' });
      } else if (office && (i === 1 || !residential || (!mixed && !residential))) {
        rooms.push({ name: 'Open office', area: 70, use: 'work' }, { name: 'Meeting room', area: 14, use: 'work' }, { name: 'Kitchenette', area: 8, use: 'service' }, { name: 'WC', area: 4, use: 'wet' }, { name: 'WC', area: 4, use: 'wet' });
      } else {
        rooms.push({ name: 'Living / kitchen', area: 32, use: 'living' }, { name: 'Bedroom', area: 13, use: 'sleeping' }, { name: 'Bedroom', area: 11, use: 'sleeping' }, { name: 'Bathroom', area: 6, use: 'wet' }, { name: 'Storage', area: 3, use: 'service' });
      }
      levels.push({ name: lvlName(i), rooms });
    }
  } else {
    const b = beds ?? (storeys > 1 ? 3 : 2);
    const nb = baths ?? Math.max(1, Math.ceil(b / 2));
    const day: R[] = [
      { name: 'Living room', area: b >= 4 ? 30 : 25, use: 'living' },
      { name: 'Kitchen / dining', area: b >= 4 ? 22 : 18, use: 'living' },
      { name: 'WC', area: 2.5, use: 'wet' },
      { name: 'Utility', area: 4, use: 'service' },
    ];
    if (/study|office|home office/.test(t)) day.push({ name: 'Study', area: 9, use: 'work' });
    if (/garage/.test(t)) day.push({ name: 'Garage', area: 20, use: 'service' });
    const night: R[] = [];
    for (let i = 0; i < b; i++) night.push({ name: i === 0 ? 'Main bedroom' : `Bedroom ${i + 1}`, area: i === 0 ? 14 : 11, use: 'sleeping' });
    for (let i = 0; i < nb; i++) night.push({ name: i === 0 && nb > 1 ? 'En-suite' : 'Bathroom', area: i === 0 && nb > 1 ? 4.5 : 6, use: 'wet' });
    if (storeys === 1) {
      levels.push({ name: lvlName(0), rooms: [...day.filter((r) => r.name !== 'WC'), ...night] });
    } else {
      levels.push({ name: lvlName(0), rooms: day });
      // Spread bedrooms over the upper floors.
      const per = Math.ceil(night.length / (storeys - 1));
      for (let i = 1; i < storeys; i++) {
        const chunk = night.slice((i - 1) * per, i * per);
        levels.push({ name: lvlName(i), rooms: chunk.length ? chunk : [{ name: 'Family room', area: 20, use: 'living' }] });
      }
    }
  }

  let footprint: Brief['footprint'] = fp ? { width: Number(fp[1]), depth: Number(fp[2]) } : null;
  if (!footprint && gross) {
    const perLevel = gross / storeys;
    const w = Math.sqrt(perLevel * 1.5);
    footprint = { width: Math.round(w * 10) / 10, depth: Math.round((perLevel / w) * 10) / 10 };
  }
  return { name, footprint, levels };
}
