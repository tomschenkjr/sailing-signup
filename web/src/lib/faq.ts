export const FAQ_SECTIONS = [
  { id: 'boat', title: 'About the boat' },
  { id: 'dock', title: 'Getting to the dock' },
  { id: 'wear', title: 'What to wear and bring' },
];
export interface EventFaq { summary: string; tips: string[] }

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
