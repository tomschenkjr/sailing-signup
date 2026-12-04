// FAQ content (#17). Hard-coded for now; edit this file to change what passengers see.
// Text in [brackets] is a placeholder for details only the captains know.

export interface FaqItem { q: string; a: string }
export interface FaqSection { id: string; title: string; items: FaqItem[] }
export interface EventFaq { summary: string; tips: string[] }

export const FAQ_SECTIONS: FaqSection[] = [
  {
    id: 'boat',
    title: 'About the boat',
    items: [
      { q: 'What boat is it?', a: '[Boat name, make and length]. Up to 12 people can be aboard, captains included, by Coast Guard rules.' },
      { q: 'Who runs the sail?', a: 'The captains handle the boat. You’re welcome to help with lines or take a turn at the wheel. Just ask.' },
      { q: 'Is there a restroom?', a: '[Yes/no, and anything guests should know about using it].' },
    ],
  },
  {
    id: 'dock',
    title: 'Getting to the dock',
    items: [
      { q: 'Where do we meet?', a: 'Monroe Harbor, [gate and dock or slip number].' },
      { q: 'When should I arrive?', a: 'About 15 minutes before the start time. We cast off on time so we can make the most of the light and wind.' },
      { q: 'Where do I park?', a: '[Parking garages, rideshare drop-off point, or transit stops near the harbor].' },
      { q: 'What if I’m running late?', a: 'Post in the sail’s chat so everyone sees it. [How long the captains can wait].' },
    ],
  },
  {
    id: 'wear',
    title: 'What to wear and bring',
    items: [
      { q: 'Shoes', a: 'Soft, light-soled shoes that grip when wet, such as boat shoes or sneakers. No heels or hard black soles.' },
      { q: 'Layers', a: 'It’s usually cooler and windier on the lake than on shore, especially after sunset. Bring a jacket or sweater even on warm days.' },
      { q: 'Sun', a: 'Sunscreen, a hat that won’t blow away, and sunglasses (a strap helps).' },
      { q: 'Food and drinks', a: 'Check the sail’s “What to bring” list and tap an item to claim it. [House rules, e.g. cans and plastic only, no red wine].' },
      { q: 'Seasickness', a: 'If you get motion sick, plan ahead. Many people take a motion-sickness remedy before boarding. Add “Motion sensitive” to your profile so the captains know.' },
    ],
  },
];

// Special-event pages (#17), keyed by the event name captains use in the Captains menu.
// Events not listed here fall back to the description captains set for the event.
export const EVENT_FAQ: Record<string, EventFaq> = {
  Boatmakase: {
    summary: 'Sushi served on the boat.',
    tips: [
      'Set your food preferences on your Profile (vegetarian, pescatarian, gluten-free…) so the captains can plan.',
      '[Who’s making the sushi and anything guests should bring, like sake or soy sauce].',
    ],
  },
  Fireworks: {
    summary: 'Watch the fireworks from the water.',
    tips: [
      'We head back after the show, so expect to return after dark.',
      'Bring a warm layer. It gets chilly on the lake at night.',
      '[Where we anchor or drift for the show].',
    ],
  },
  'Air & Water Show': {
    summary: 'Watch the Chicago Air and Water Show from the lake.',
    tips: [
      'It’s a long day in the sun with lots of boats around. Bring sunscreen, a hat and plenty of water.',
      'The jets are loud. Ear protection is a good idea, especially for kids.',
      '[Where we watch from and when we leave the dock].',
    ],
  },
  Sunset: {
    summary: 'An evening sail timed for sunset.',
    tips: ['Bring a warm layer for the ride back.', 'A camera or phone with plenty of battery.'],
  },
};

export interface FaqQuestion {
  id: string;
  section: string;
  anchor: string;
  question: string;
  answer: string;
}

export function faqHref(section: string, anchor?: string) {
  return `#/faq/${encodeURIComponent(section)}${anchor ? `/${encodeURIComponent(anchor)}` : ''}`;
}
