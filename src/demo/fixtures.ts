/**
 * The invented company behind "Look around with demo data". Every name, company and address is
 * made up; email addresses use the reserved example domains only; pictures are local abstract
 * shapes (no people).
 */
import type { InboxLabel } from '../api/contract.js';

export const DEMO_SETTINGS: Readonly<Record<string, string>> = {
  PLATFORM_NAME: 'Rangmanch Costumes',
  PLATFORM_DESCRIPTION: 'an online costume design and rental platform for fashion labels and film and OTT costume teams in India',
  COMPANY_LEGAL_NAME: 'Rangmanch Costumes Private Limited',
  POSTAL_ADDRESS: '14 Example Lane, Andheri West, Mumbai 400053, India',
  PRIVACY_EMAIL: 'privacy@example.com',
  SITE_URL: 'https://www.example.com',
  MAIL_FROM: 'Rangmanch Costumes <hello@example.com>',
  BRAND_COLOUR: '#B4236C',
  SEGMENTS: 'fashion=Fashion designers and labels;film_ott=Costume teams in film and OTT',
};

export interface DemoFeature {
  id: string;
  name: string;
  path: string;
  description: string;
  audience: string[];
}

export const DEMO_FEATURES: readonly DemoFeature[] = [
  { id: 'fabric-library', name: 'Fabric Library', path: '/fabrics', description: 'Browse 2,000 fabrics with prices per metre and order swatches to your studio.', audience: ['fashion', 'film_ott'] },
  { id: 'tech-pack-builder', name: 'Tech Pack Builder', path: '/tech-pack', description: 'Turn a sketch into a factory-ready tech pack with measurements and trims.', audience: ['fashion'] },
  { id: 'period-wardrobe', name: 'Period Wardrobe Rentals', path: '/period-wardrobe', description: 'Rent researched period costumes for shoots, delivered and collected.', audience: ['film_ott'] },
  { id: 'karigar-network', name: 'Karigar Network', path: '/karigars', description: 'Find embroidery and tailoring artisans by craft and city.', audience: ['fashion', 'film_ott'] },
  { id: 'fitting-scheduler', name: 'Fitting Scheduler', path: '/fittings', description: 'Book fittings with actors and models and share call sheets in one place.', audience: ['film_ott'] },
];

const FIRST = [
  'Meera', 'Arjun', 'Kavya', 'Rohan', 'Sanjay', 'Priya', 'Ananya', 'Vikram', 'Rahul', 'Ishaan', 'Diya', 'Aditi', 'Kabir', 'Neha', 'Tara', 'Farhan',
  'Lakshmi', 'Siddharth', 'Pooja', 'Aarav', 'Zoya', 'Nikhil', 'Sneha', 'Harsh', 'Ritika', 'Varun', 'Simran', 'Manish', 'Gauri', 'Imran',
];
const LAST = ['Iyer', 'Mehta', 'Nair', 'Kapoor', 'Rao', 'Sharma', 'Das', 'Joshi', 'Verma', 'Bose', 'Menon', 'Gill', 'Khan', 'Patel', 'Reddy', 'Chatterjee', 'Pillai', 'Kulkarni', 'Sethi', 'Banerjee'];
const COMPANIES = [
  'Studio Kesar', 'Neel Threads', 'Chhaya Films', 'Laal Dupatta Label', 'Mitti Couture', 'Reel Wardrobe Co', 'Taana Baana', 'Saffron Frame Studios',
  'Kora Atelier', 'Moonlit Pictures', 'Gulmohar Label', 'Indigo Reel', 'Zari House', 'Silver Screen Costumes', 'Chikan Story', 'Monsoon Productions',
];
const ROLES = ['Founder', 'Head designer', 'Costume designer', 'Wardrobe supervisor', 'Production designer', 'Creative director', 'Stylist', 'Assistant costume designer'];
const DOMAINS = ['example.com', 'example.net', 'example.org'];

export interface DemoPerson {
  name: string;
  email: string;
  company: string;
  role: string;
}

/** 60 invented people with addresses on the reserved example domains. */
export function demoPeople(count = 60): DemoPerson[] {
  const out: DemoPerson[] = [];
  for (let i = 0; out.length < count; i += 1) {
    const first = FIRST[i % FIRST.length] as string;
    const last = LAST[(i * 7 + Math.floor(i / FIRST.length)) % LAST.length] as string;
    const email = `${first}.${last}${i >= FIRST.length ? i : ''}@${DOMAINS[i % DOMAINS.length]}`.toLowerCase();
    out.push({ name: `${first} ${last}`, email, company: COMPANIES[i % COMPANIES.length] as string, role: ROLES[i % ROLES.length] as string });
  }
  return out;
}

export interface DemoReply {
  /** Index into the people list (all were sent the first weekly email). */
  person: number;
  label: InboxLabel;
  kind: 'reply' | 'auto';
  daysAgo: number;
  text: string;
  summary: string;
  needsReply: boolean;
  suggestion: { text: string; by: 'claude' | 'template'; usesFact: boolean; note: string | null } | null;
}

export const DEMO_REPLIES: readonly DemoReply[] = [
  {
    person: 0,
    label: 'interested',
    kind: 'reply',
    daysAgo: 7,
    text: 'Hi, the fabric library looks lovely. How do the swatch samples work? We are keen to try it for our festive collection.',
    summary: 'Keen to try the fabric library for a festive collection; asks how swatches work.',
    needsReply: true,
    suggestion: {
      text: 'Thank you, I am glad it caught your eye. You can pick fabrics in the library and order swatches straight to your studio, so you can feel them before you decide. Would a short call this week help you choose for the festive collection?',
      by: 'claude',
      usesFact: true,
      note: null,
    },
  },
  {
    person: 1,
    label: 'interested',
    kind: 'reply',
    daysAgo: 3,
    text: 'Sounds good. Please sign me up, and send me a few more details when you can.',
    summary: 'Wants to sign up and asks for more details.',
    needsReply: true,
    suggestion: {
      text: "Thank you for getting back to us. I'm glad this caught your eye. Would you like a short call this week, or shall I send you a few more details?",
      by: 'template',
      usesFact: false,
      note: null,
    },
  },
  {
    person: 2,
    label: 'question',
    kind: 'reply',
    daysAgo: 6,
    text: 'Do you have silk and khadi in the library? And can swatches be sent to Chennai?',
    summary: 'Asks whether the library has silk and khadi, and about swatches to Chennai.',
    needsReply: true,
    suggestion: {
      text: 'Thanks for your question. The library has over 2,000 fabrics with prices per metre, and swatches can be ordered to your studio. Let me check the silk and khadi range and delivery to Chennai, and come back to you shortly.',
      by: 'claude',
      usesFact: true,
      note: 'Claude was not sure about delivery to Chennai, so the answer says you will check.',
    },
  },
  {
    person: 3,
    label: 'wants_call',
    kind: 'reply',
    daysAgo: 5,
    text: 'Could we speak on Thursday? I would like a quick walk-through for my team.',
    summary: 'Asks for a call on Thursday to walk the team through it.',
    needsReply: true,
    suggestion: { text: 'Happy to talk. Thursday works for us. What time suits you and your team?', by: 'claude', usesFact: false, note: null },
  },
  {
    person: 4,
    label: 'not_interested',
    kind: 'reply',
    daysAgo: 5,
    text: 'Thanks, but this is not for us right now.',
    summary: 'Not interested for now.',
    needsReply: false,
    suggestion: { text: "Thanks for letting us know. We won't take more of your time.", by: 'template', usesFact: false, note: null },
  },
  {
    person: 5,
    label: 'unsubscribe_request',
    kind: 'reply',
    daysAgo: 6,
    text: 'Please remove me from this list.',
    summary: 'Asked to stop emails. Added to Do not email.',
    needsReply: false,
    suggestion: null,
  },
  {
    person: 6,
    label: 'out_of_office',
    kind: 'auto',
    daysAgo: 3,
    text: 'I am out of the office until Monday with limited access to email.',
    summary: 'Out of office until Monday.',
    needsReply: false,
    suggestion: null,
  },
  {
    person: 7,
    label: 'other',
    kind: 'reply',
    daysAgo: 2,
    text: 'Forwarding this to our production head, who looks after fabrics.',
    summary: 'Forwarded the email to their production head.',
    needsReply: false,
    suggestion: null,
  },
];

/**
 * Index of the person whose mailbox was full (a soft bounce: one hard bounce in 44 would cross the
 * 2% limit and stop all sending, which is not the calm demo we want), of the one who asked by phone
 * not to be emailed, and of the one who unsubscribed by link.
 */
export const MAILBOX_FULL_PERSON = 42;
export const ASKED_BY_PHONE_PERSON = 45;
export const UNSUBSCRIBED_PERSON = 8;
