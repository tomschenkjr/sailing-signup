import { EVENT_FAQ, FAQ_SECTIONS } from './lib/faq';
import type { Forecast, Sail } from './lib/types';

const TZ = 'America/Chicago';
const localHour = (iso: string) => Number(new Date(iso).toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false })) % 24;
const answer = (section: string, q: string) =>
  FAQ_SECTIONS.find((s) => s.id === section)?.items.find((i) => i.q === q)?.a ?? '';

/** #19: the FAQ, boiled down to what matters for this particular sail. */
export function PlanYourDay({ sail, forecast, eventDescription }: {
  sail: Sail; forecast: Forecast | null; eventDescription: string | null;
}) {
  const start = localHour(sail.starts_at);
  const end = localHour(sail.ends_at) || 24;
  const evening = end >= 19 || end < start;
  const daytime = start < 18;
  const cool = forecast?.temp_f != null && forecast.temp_f < 65;
  const bumpy = forecast?.flags.includes('might be bumpy');
  const calm = forecast?.flags.includes('likely motoring');

  const wear: string[] = ['Soft, light-soled shoes that grip when wet.'];
  if (evening || cool) wear.push(evening ? 'A warm layer: it cools off fast on the water after sunset.' : 'A warm layer: it’s a cool day on the lake.');
  else wear.push('A light layer: it’s usually cooler on the lake than on shore.');
  if (daytime) wear.push('Sunscreen, a hat and sunglasses.');
  if (bumpy) wear.push('It might be bumpy. If you get seasick, take something before you board.');
  if (calm) wear.push('Light wind is forecast, so expect a calm cruise, mostly under motor.');

  const ev = sail.event_tag ? EVENT_FAQ[sail.event_tag] : undefined;

  return (
    <div className="stack-s plan">
      <div>
        <h4>Getting there</h4>
        <p className="m0">{answer('dock', 'Where do we meet?')} {answer('dock', 'When should I arrive?')}</p>
      </div>
      <div>
        <h4>What to wear and bring</h4>
        <ul>{wear.map((w) => <li key={w}>{w}</li>)}</ul>
      </div>
      {sail.event_tag && (eventDescription || ev) && (
        <div>
          <h4>{sail.event_tag}</h4>
          <p className="m0">{eventDescription || ev?.summary}</p>
          {ev && <ul>{ev.tips.map((t) => <li key={t}>{t}</li>)}</ul>}
        </div>
      )}
      <a href="#/faq" className="link small">Read the full FAQ</a>
    </div>
  );
}
