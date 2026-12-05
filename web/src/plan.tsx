import { Section } from './components';
import { EVENT_FAQ, faqHref, type FaqQuestion } from './lib/faq';
import type { EventType, Forecast, Sail } from './lib/types';
import { StoredImage } from './ui/StoredImage';
import burnhamMap from './assets/burnham-harbor.webp';
import './styles/sail-day.css';

const TZ = 'America/Chicago';
const localHour = (iso: string) => Number(new Date(iso).toLocaleString('en-US', {
  timeZone: TZ, hour: 'numeric', hour12: false,
})) % 24;

// Harbor reference point published by the Chicago Harbors. A sail's exact pin
// takes precedence when supplied by a captain.
const burnhamHarbor = { latitude: 41.8535, longitude: -87.6102167 };
const burnhamMapBounds = { west: -87.624, south: 41.8489, east: -87.599, north: 41.861 };

function burnhamMarker(latitude: number, longitude: number) {
  const { west, south, east, north } = burnhamMapBounds;
  const x = 100 * (longitude - west) / (east - west);
  const y = 100 * (north - latitude) / (north - south);
  return x >= 0 && x <= 100 && y >= 0 && y <= 100 ? { left: `${x}%`, top: `${y}%` } : null;
}

function MeetingMap({ place, pin, query = place }: {
  place: string;
  query?: string;
  pin: { latitude: number; longitude: number } | null;
}) {
  const googleMaps = new URL('https://www.google.com/maps/search/');
  googleMaps.search = new URLSearchParams({ api: '1', query }).toString();

  if (!pin) return <a className="sail-day-link" href={googleMaps.href} target="_blank" rel="noopener noreferrer">Open in Google Maps</a>;

  const { latitude, longitude } = pin;
  const marker = burnhamMarker(latitude, longitude);
  const margin = .0025;
  const bounds = [
    Math.max(-180, longitude - margin), Math.max(-85, latitude - margin),
    Math.min(180, longitude + margin), Math.min(85, latitude + margin),
  ];
  const preview = new URL('https://www.openstreetmap.org/export/embed.html');
  preview.search = new URLSearchParams({
    bbox: bounds.join(','), layer: 'mapnik', marker: `${latitude},${longitude}`,
  }).toString();

  return (
    <div className={marker ? 'sail-map sail-map-local' : 'sail-map'}>
      {marker ? (
        <div className="sail-map-preview" aria-hidden="true">
          <img src={burnhamMap} alt="" width={1200} height={780} loading="lazy" />
          <span className="sail-map-pin" style={marker} />
        </div>
      ) : (
        <iframe src={preview.href} loading="lazy" title={`Map preview for ${place}`} aria-hidden="true" tabIndex={-1} />
      )}
      <a className="sail-map-open" href={googleMaps.href} target="_blank" rel="noopener noreferrer">
        <span>Open in Google Maps</span>
      </a>
      <a className="sail-map-attribution sail-day-link small muted" href="https://www.openstreetmap.org/copyright"
        target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
    </div>
  );
}

export function SailDaySections({ sail, forecast, event, faq }: {
  sail: Sail;
  forecast: Forecast | null;
  event: EventType | undefined;
  faq: Pick<FaqQuestion, 'section' | 'anchor' | 'answer'>[];
}) {
  const answer = (section: string, anchor: string) => faq.find((entry) => entry.section === section && entry.anchor === anchor)?.answer;
  const meeting = sail.location || answer('dock', 'meeting-spot') || 'Burnham Harbor, Chicago';
  const arrival = answer('dock', 'arrival');
  const exactPin = sail.meeting_latitude != null && sail.meeting_longitude != null
    ? { latitude: sail.meeting_latitude, longitude: sail.meeting_longitude } : null;
  const usesBurnham = /^Burnham Harbor\b/i.test(meeting);
  const pin = exactPin ?? (usesBurnham ? burnhamHarbor : null);
  const directions = exactPin ? `${exactPin.latitude},${exactPin.longitude}`
    : !sail.location && usesBurnham ? 'Burnham Harbor, Chicago' : meeting;

  const start = localHour(sail.starts_at);
  const end = localHour(sail.ends_at) || 24;
  const wear = [answer('wear', 'shoes'), answer('wear', 'layers'), start < 18 ? answer('wear', 'sun') : undefined];
  if (end >= 19 || end < start || (forecast?.temp_f != null && forecast.temp_f < 65)) {
    wear.push('Bring a warm layer. It can cool off quickly on the water.');
  }
  if (forecast?.flags.includes('might be bumpy')) wear.push('It might be bumpy. Plan ahead if you get seasick.');
  const guidance = wear.filter(Boolean);
  const fallback = sail.event_tag ? EVENT_FAQ[sail.event_tag] : undefined;
  const eventText = event?.details || event?.description || fallback?.summary;

  return (
    <div className="sail-day-sections stack">
      <Section title="Getting there">
        {meeting && <p className="pre"><strong>{meeting}</strong></p>}
        {arrival && <p className="pre">{arrival}</p>}
        {meeting && <MeetingMap place={meeting} pin={pin} query={directions} />}
        <a className="sail-day-link" href={faqHref('dock', 'parking')}>Parking and directions FAQ</a>
      </Section>
      <Section title="What to wear">
        {guidance.length > 0 && <ul>{guidance.map((item, i) => <li key={i}>{item}</li>)}</ul>}
        <a className="sail-day-link" href={faqHref('wear')}>What to wear FAQ</a>
      </Section>
      {sail.event_tag && (
        <Section title="Event">
          {event?.image_path && event.image_alt_text && <StoredImage path={event.image_path} alt={event.image_alt_text} />}
          <h4>{sail.event_tag}</h4>
          {eventText && <p className="pre">{eventText}</p>}
          {!event?.details && fallback && <ul>{fallback.tips.map((tip) => <li key={tip}>{tip}</li>)}</ul>}
          <a className="sail-day-link" href={faqHref('events')}>Special events FAQ</a>
        </Section>
      )}
    </div>
  );
}
