"use strict";
/**
 * Intake-2, "Site & Deployment Specification" — VFARM_BUYER_INTAKE.v1 as the
 * buyer sees it (2026-10-14, Destiny; Hardik's field list of 14 Oct in
 * #bha-coordination, VFARM_INTAKE_2_FIELD_LIST.md, from the locked contract's
 * section 1.B; Jason's go-ahead the same day: a unique-link page, not a Google
 * Form, writing onto the lead's existing record).
 *
 * **v2, the NFT leafy-greens rack (25 Nov 2026, Destiny — Jegan's marking in
 * C0ASMPYQLG3 1795447055.043229, on Jason's ask in the same thread; Hardik is
 * no longer at BHA).** Shibu's Pilot 1 rack is NFT leafy greens, not the tomato
 * tray, so 9 questions are reworded for it, 27 and 29 are removed, and 10 crop
 * and site questions (32 to 41) are added. `n` is a question's fixed number and
 * is never reused: the upload fields stay 5 and 31, and 27 and 29 are gone, not
 * renumbered. 39 fields.
 *
 * The label is the key an answer is stored under, so changing one is a
 * contract change: here, then BUILD_LOG, with Jason's yes before a buyer sees
 * it. `id` is only the page's form-control name and is never stored.
 *
 * This is the one place the server (validation, the buyer page) and the Early
 * Access tab (display) read the fields from.
 *
 * A "Structured" field in the contract is a `group`: its parts are stored as
 * one object under the field's label, each part under its own label. Where
 * the contract says "Unknown allowed", the part is free text so a buyer can
 * write a number or "Unknown"; a part the contract leaves open is optional.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.FOLLOW_UP = exports.INTAKE2_FILES_PER_FIELD = exports.INTAKE2_FILE_MAX_BYTES = exports.INTAKE2_FILE_TYPES = exports.INTAKE2_SECTIONS = exports.INTAKE2_FIELDS = exports.INTAKE2_CONTRACT = void 0;
exports.answerText = answerText;
exports.followUpPlan = followUpPlan;
exports.INTAKE2_CONTRACT = 'VFARM_BUYER_INTAKE.v2';
const UNITS_LEN = ['mm', 'cm', 'm', 'in', 'ft'];
const YNU = ['Yes', 'No', 'Unknown'];
const AVAIL = ['Available', 'Planned', 'Not available', 'Unknown'];
const WHO = ['Buyer staff', 'Facility/operator partner', 'BHA involvement requested', 'Not decided', 'Other'];
const NUM_OR_UNKNOWN = 'A number, or Unknown';
exports.INTAKE2_FIELDS = [
    { n: 1, id: 'f1', label: 'What deployment outcome should this first vFarm installation support?', required: true, kind: 'longtext' },
    { n: 2, id: 'f2', label: 'Which unit type should BHA evaluate?', required: true, kind: 'select', options: ['NFT leafy-greens rack (4 channels of 4.5 ft per level)', 'Unsure — BHA to confirm fit'] },
    { n: 3, id: 'f3', label: 'How many racks should the feasibility review evaluate?', required: true, kind: 'integer', min: 1 },
    {
        n: 4,
        id: 'f4',
        label: 'How do you expect the racks to be arranged?',
        required: true,
        kind: 'select',
        hint: 'Place racks in a row with both channel ends reachable: harvest and channel cleaning happen at the ends, and the reservoir sits at the base of each rack.',
        options: ['Single row', 'Multiple rows', 'Along a wall/perimeter', 'Layout not yet decided', 'Other'],
        detail: { label: 'Describe the arrangement', when: 'Other', required: true },
    },
    { n: 5, id: 'f5', label: 'Upload a site sketch or marked-up floor plan, if available.', required: false, kind: 'file' },
    {
        n: 6,
        id: 'f6',
        label: 'Confirm the proposed installation site.',
        required: true,
        kind: 'group',
        hint: 'We have filled in the site we hold for you. Please confirm it or correct it, and add the floor or room.',
        parts: [
            { key: 'p1', label: 'Facility/site name', kind: 'text', required: true, prefill: 'facility' },
            { key: 'p2', label: 'Street or location reference', kind: 'text', required: true, prefill: 'street' },
            { key: 'p3', label: 'City', kind: 'text', required: true, prefill: 'city' },
            { key: 'p4', label: 'Region', kind: 'text', required: true, prefill: 'region' },
            { key: 'p5', label: 'Country', kind: 'text', required: true, prefill: 'country' },
            { key: 'p6', label: 'Floor or room', kind: 'text', required: true },
        ],
    },
    {
        n: 7,
        id: 'f7',
        label: 'What clear installation footprint is available?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Length', kind: 'number', required: true },
            { key: 'p2', label: 'Width', kind: 'number', required: true },
            { key: 'p3', label: 'Clear height', kind: 'number', required: true },
            { key: 'p4', label: 'Unit', kind: 'select', options: UNITS_LEN, required: true },
        ],
    },
    {
        n: 8,
        id: 'f8',
        label: 'What service clearance is available around the installation area?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Front', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p2', label: 'Left', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p3', label: 'Right', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p4', label: 'Rear', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p5', label: 'Unit', kind: 'select', options: UNITS_LEN, required: true },
            { key: 'p6', label: 'At least one side of each channel end free for harvest and channel cleaning', kind: 'select', options: YNU, required: true },
        ],
    },
    {
        n: 9,
        id: 'f9',
        label: 'Describe the floor, level and anchoring conditions.',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Level/floor', kind: 'text', required: true, hint: 'For example ground floor, level 2' },
            { key: 'p2', label: 'Floor surface', kind: 'text', required: true, hint: 'For example sealed concrete, tile' },
            { key: 'p3', label: 'Anchoring allowed', kind: 'select', options: YNU, required: true },
            { key: 'p4', label: 'Load concerns', kind: 'select', options: ['None known', 'Yes', 'Unknown'], required: true },
            { key: 'p5', label: 'Notes', kind: 'text' },
        ],
    },
    {
        n: 10,
        id: 'f10',
        label: 'Describe the delivery path from building entry to the installation area.',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Narrowest width', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p2', label: 'Narrowest height', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p3', label: 'Unit', kind: 'select', options: UNITS_LEN, required: true },
            { key: 'p4', label: 'Stairs', kind: 'select', options: ['Yes', 'No'], required: true },
            { key: 'p5', label: 'Freight/passenger lift', kind: 'select', options: ['Yes', 'No', 'Not applicable'], required: true },
            { key: 'p6', label: 'Loading access', kind: 'text', required: true, hint: 'For example loading dock, street parking, none' },
            { key: 'p7', label: 'Notes', kind: 'text' },
        ],
    },
    {
        n: 11,
        id: 'f11',
        label: 'Describe the 110 V outlet for the rack.',
        required: true,
        kind: 'group',
        hint: 'The rack runs on 120 V single phase and draws under 300 W, so only the outlet near it matters here.',
        parts: [
            { key: 'p1', label: '110 V outlet within 3 m of the rack', kind: 'select', options: YNU, required: true },
            { key: 'p2', label: 'GFCI protected', kind: 'select', options: YNU, required: true },
            { key: 'p3', label: 'Racks sharing that circuit', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p4', label: 'Notes', kind: 'text' },
        ],
    },
    {
        n: 12,
        id: 'f12',
        label: 'Describe the water connection available at the proposed installation point.',
        required: true,
        kind: 'group',
        hint: 'NFT greens are sensitive to the inlet water: its source and quality set the nutrient mix.',
        parts: [
            { key: 'p1', label: 'Availability', kind: 'select', options: AVAIL, required: true },
            { key: 'p2', label: 'Source', kind: 'select', options: ['Tap/municipal', 'RO', 'Well', 'Other', 'Unknown'], required: true },
            { key: 'p3', label: 'Potable', kind: 'select', options: YNU },
            { key: 'p4', label: 'Supply pressure', kind: 'text', hint: 'If known' },
            { key: 'p5', label: 'TDS or EC', kind: 'text', hint: 'If known' },
            { key: 'p6', label: 'pH', kind: 'text', hint: 'If known' },
            { key: 'p7', label: 'Chlorine', kind: 'text', hint: 'If known' },
            { key: 'p8', label: 'Distance', kind: 'text', hint: 'From the installation point, with a unit' },
            { key: 'p9', label: 'Notes', kind: 'text' },
        ],
    },
    {
        n: 13,
        id: 'f13',
        label: 'How would water be drained or removed from the installation area?',
        required: true,
        kind: 'select',
        options: ['Floor drain', 'Sink/service drain', 'Contained collection/pump-out', 'No route identified', 'Unknown', 'Other'],
        detail: { label: 'Distance and notes' },
    },
    {
        n: 14,
        id: 'f14',
        label: 'Describe the indoor or protected conditions at the installation site.',
        required: true,
        kind: 'group',
        hint: 'Lettuce bolts in a warm room, so the room temperature through the year decides the crop plan.',
        parts: [
            { key: 'p1', label: 'Conditions', kind: 'select', options: ['Fully indoor', 'Protected but not conditioned', 'Semi-exposed', 'Exposed', 'Unknown'], required: true },
            { key: 'p2', label: 'Weather exposure', kind: 'text' },
            { key: 'p3', label: 'Air conditioning in the room', kind: 'select', options: YNU, required: true },
            { key: 'p5', label: 'Room temperature range through the year', kind: 'text', required: true, hint: 'With a unit, or Unknown' },
            { key: 'p6', label: 'Room humidity range through the year', kind: 'text', required: true, hint: 'Percent, or Unknown' },
            { key: 'p4', label: 'Notes', kind: 'text' },
        ],
    },
    {
        n: 15,
        id: 'f15',
        label: 'What operating environment should the review account for?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Expected minimum temperature', kind: 'text', hint: 'With a unit, or Unknown' },
            { key: 'p2', label: 'Expected maximum temperature', kind: 'text', hint: 'With a unit, or Unknown' },
            { key: 'p3', label: 'Expected minimum humidity', kind: 'text', hint: 'Percent, or Unknown' },
            { key: 'p4', label: 'Expected maximum humidity', kind: 'text', hint: 'Percent, or Unknown' },
            { key: 'p5', label: 'Ventilation', kind: 'text', required: true, hint: 'What moves air there, or Unknown' },
            { key: 'p6', label: 'Exposure', kind: 'multi', options: ['Dust', 'Pests', 'Chemicals', 'Salt/industrial exposure', 'None known', 'Unknown'], required: true },
        ],
    },
    {
        n: 16,
        id: 'f16',
        label: 'What facility approvals or permits are already known?',
        required: true,
        kind: 'multi',
        options: ['Owner approval', 'Landlord approval', 'Facilities approval', 'Electrical/plumbing permit', 'Food/licensing review', 'None identified', 'Unknown'],
        detail: { label: 'Details' },
    },
    { n: 17, id: 'f17', label: 'What installation access or work restrictions apply?', required: true, kind: 'longtext', hint: '"None known" is a fine answer.' },
    {
        n: 18,
        id: 'f18',
        label: 'What network connectivity is available at the installation area?',
        required: true,
        kind: 'multi',
        hint: 'The rack controller needs Wi-Fi or an Ethernet point at the rack.',
        options: ['Ethernet', 'Wi-Fi', 'Cellular only', 'None', 'Unknown'],
        detail: { label: 'Notes' },
    },
    { n: 19, id: 'f19', label: 'Who would operate the rack day to day?', required: true, kind: 'select', options: WHO, detail: { label: 'Role and notes' } },
    { n: 20, id: 'f20', label: 'Who would own routine cleaning and maintenance responsibilities?', required: true, kind: 'select', options: WHO, detail: { label: 'Notes' } },
    {
        n: 21,
        id: 'f21',
        label: 'What monitoring or interaction does your team need?',
        required: true,
        kind: 'multi',
        options: ['On-site checks', 'Remote status', 'Alerts', 'Reporting', 'Data export', 'Training', 'Not sure'],
        detail: { label: 'Priority notes' },
    },
    {
        n: 22,
        id: 'f22',
        label: 'When could the site be ready for installation review?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Date or month', kind: 'month', required: true },
            { key: 'p2', label: 'Confidence', kind: 'select', options: ['Target', 'Confirmed', 'Unknown'], required: true },
        ],
    },
    {
        n: 23,
        id: 'f23',
        label: 'What is the current internal approval and budget status?',
        required: true,
        kind: 'select',
        options: ['Exploratory', 'Budget range identified', 'Internal approval in progress', 'Approved subject to feasibility/terms', 'Unknown'],
        detail: { label: 'Notes' },
    },
    { n: 24, id: 'f24', label: 'Who must participate in a feasibility or commercial decision?', required: true, kind: 'longtext', hint: 'Roles, names and how each prefers to be contacted.' },
    { n: 25, id: 'f25', label: 'What currently blocks a site review or pilot decision?', required: true, kind: 'longtext', hint: '"No blocker known" is a fine answer.' },
    {
        n: 26,
        id: 'f26',
        label: 'Can your team provide structured operating feedback if a pilot review proceeds?',
        required: true,
        kind: 'select',
        options: ['Yes', 'No', 'Needs discussion'],
        detail: { label: 'Constraints' },
    },
    { n: 28, id: 'f28', label: 'What decision criteria will you use when the price is put to you?', required: false, kind: 'longtext', hint: 'The price itself comes from BHA\'s cost review, not from this form.' },
    {
        n: 30,
        id: 'f30',
        label: 'What local food-safety or health rules apply to growing and handling leafy greens for eating at this site?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p2', label: 'Jurisdiction/authority', kind: 'text', required: true, hint: 'For example the city or county health department, or Unknown' },
            { key: 'p3', label: 'Known food-safety or health rules for growing and handling produce', kind: 'text', required: true, hint: '"None known" is a fine answer' },
            { key: 'p4', label: 'Responsible contact', kind: 'text' },
            { key: 'p5', label: 'Notes', kind: 'text' },
        ],
    },
    { n: 31, id: 'f31', label: 'Upload supporting site, utility, approval or compliance documents, if available.', required: false, kind: 'file' },
    // 32 to 41: the NFT leafy-greens questions (25 Nov 2026, Jegan).
    {
        n: 32,
        id: 'f32',
        label: 'Which greens do you want to grow first?',
        required: true,
        kind: 'multi',
        options: ['Lettuce varieties', 'Basil', 'Spinach', 'A mix of greens', 'Not sure yet'],
        detail: { label: 'Varieties or notes' },
    },
    {
        n: 33,
        id: 'f33',
        label: 'Should the kit ship with seed and starter plugs, or will you buy them locally?',
        required: true,
        kind: 'select',
        options: ['Ship seed and starter plugs with the kit', 'We will buy seed locally', 'Not decided'],
    },
    {
        n: 34,
        id: 'f34',
        label: 'Who will seed and transplant?',
        required: true,
        kind: 'select',
        options: ['Our team, from the BHA procedure', 'Seedlings supplied to us', 'Not decided'],
        detail: { label: 'Notes' },
    },
    {
        n: 35,
        id: 'f35',
        label: 'How do you want to harvest?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Harvest style', kind: 'select', options: ['Whole head', 'Cut-and-come-again', 'Not decided'], required: true },
            { key: 'p2', label: 'How often', kind: 'select', options: ['Every week', 'Every two weeks', 'Other', 'Not decided'], required: true },
            { key: 'p3', label: 'Notes', kind: 'text' },
        ],
    },
    {
        n: 36,
        id: 'f36',
        label: 'Where will the produce go?',
        required: true,
        kind: 'select',
        options: ['Sale', 'A kitchen', 'Demonstration', 'Not decided', 'Other'],
        detail: { label: 'Details', when: 'Other', required: true },
    },
    {
        n: 37,
        id: 'f37',
        label: 'What yield are you aiming for?',
        required: true,
        kind: 'group',
        hint: 'For reference, the prototype carries 40 net cups on 4 channels, 10 per channel, on a 30 to 40 day cycle after transplant.',
        parts: [
            { key: 'p1', label: 'Heads per channel per cycle', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p2', label: 'Heads per week per rack', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
        ],
    },
    {
        n: 38,
        id: 'f38',
        label: 'At full run, how many levels per rack and how many racks do you plan?',
        required: true,
        kind: 'group',
        hint: 'This sets the yield target and the water sizing together.',
        parts: [
            { key: 'p1', label: 'Levels per rack', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
            { key: 'p2', label: 'Racks', kind: 'text', required: true, hint: NUM_OR_UNKNOWN },
        ],
    },
    {
        n: 39,
        id: 'f39',
        label: 'Does daylight reach the rack?',
        required: true,
        kind: 'select',
        hint: 'This sets the timer plan for the grow lights.',
        options: ['Dark room, no daylight', 'Some daylight', 'Direct sunlight on the rack', 'Unknown'],
    },
    {
        n: 40,
        id: 'f40',
        label: 'What hygiene arrangements are there at the rack?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Hand wash point near the rack', kind: 'select', options: YNU, required: true },
            { key: 'p2', label: 'Footwear or pest rules for the room', kind: 'text', hint: '"None" is a fine answer' },
            { key: 'p3', label: 'Who cleans the channels and reservoir between cycles', kind: 'select', options: WHO, required: true },
        ],
    },
    {
        n: 41,
        id: 'f41',
        label: 'Where would nutrient and seed be stored, and spent nutrient solution disposed of?',
        required: true,
        kind: 'group',
        parts: [
            { key: 'p1', label: 'Dry shelf for nutrient A and B and seed', kind: 'select', options: YNU, required: true },
            { key: 'p2', label: 'Where spent nutrient solution can be disposed of', kind: 'text', required: true, hint: 'For example a sink or floor drain, or Unknown' },
        ],
    },
];
/** Grouped for the page and the dashboard, in the list's own order. The titles are ours, not the contract's. */
exports.INTAKE2_SECTIONS = [
    { title: 'The installation', fields: [1, 2, 3, 4, 5] },
    { title: 'The crop', fields: [32, 33, 34, 35, 36, 37, 38] },
    { title: 'The site', fields: [6, 7, 8, 9, 10] },
    { title: 'Power, water and environment', fields: [11, 12, 13, 14, 15, 39] },
    { title: 'Approvals and access', fields: [16, 17, 18] },
    { title: 'Operation and hygiene', fields: [19, 20, 21, 40, 41] },
    { title: 'Timing and decision', fields: [22, 23, 24, 25, 26] },
    { title: 'Pricing and food safety', fields: [28, 30, 31] },
];
/** File limits for the two upload fields. */
exports.INTAKE2_FILE_TYPES = { 'application/pdf': 'PDF', 'image/jpeg': 'JPG', 'image/png': 'PNG' };
exports.INTAKE2_FILE_MAX_BYTES = 15 * 1024 * 1024;
exports.INTAKE2_FILES_PER_FIELD = 5;
/** Human-readable text for one stored answer, for the dashboard and the Slack alert. */
function answerText(f, v) {
    if (v === null || v === undefined || v === '')
        return '';
    if (f.kind === 'longtext' || f.kind === 'integer')
        return String(v);
    if (f.kind === 'file') {
        const files = Array.isArray(v) ? v : [];
        return files.map((x) => x.name).join(', ');
    }
    if (f.kind === 'select' || f.kind === 'multi') {
        const o = (v ?? {});
        const main = f.kind === 'select' ? o.choice ?? '' : (o.choices ?? []).join(', ');
        return o.detail ? `${main} (${o.detail})` : main;
    }
    if (f.kind !== 'group')
        return String(v);
    const o = (v ?? {});
    return f.parts
        .map((p) => {
        const x = o[p.label];
        if (x === null || x === undefined || x === '' || (Array.isArray(x) && !x.length))
            return '';
        return `${p.label}: ${Array.isArray(x) ? x.join(', ') : String(x)}`;
    })
        .filter(Boolean)
        .join(' · ');
}
/**
 * The follow-up timing (15 Oct 2026, Destiny), counted from the first Form 2 email that went
 * out. The numbers live here and nowhere else: the server's sweep sends by them and the page's
 * tracker shows them, so the two cannot disagree about when a reminder is due.
 */
exports.FOLLOW_UP = { first_days: 3, second_days: 7, unresponsive_days: 14, max_attempts: 3, tick_minutes: 15 };
const DAY_MS = 86_400_000;
/**
 * Where a lead's Form 2 follow-ups stand, as four steps: Form 2 sent, reminder 1, reminder 2,
 * marked unresponsive. A due date is the earliest the 15-minute sweep will act, using the same
 * spacing it uses (reminder 2 at least 4 days after reminder 1, unresponsive at least 7 after
 * reminder 2). Answering, or a closed lead, stops what has not happened.
 */
function followUpPlan(inv, opts = {}) {
    if (!inv)
        return null;
    const sent = (inv.sends ?? []).filter((s) => s.outcome === 'sent');
    const first = sent[0]?.at ?? null;
    const lastFail = (inv.sends ?? []).filter((s) => s.outcome === 'failed').slice(-1)[0];
    const stopNote = opts.answered_at ? 'not needed, they answered' : opts.closed ? 'stopped, lead closed' : null;
    const steps = [
        first
            ? { key: 'sent', label: 'Form 2 sent', state: 'done', at: first }
            : { key: 'sent', label: 'Form 2 sent', state: lastFail ? 'failed' : 'due', at: lastFail?.at ?? null, note: lastFail ? `did not go: ${lastFail.error}` : 'not sent yet' },
    ];
    const f = inv.followups ?? {};
    const start = first ? Date.parse(first) : null;
    const step = (key, label, dueMs) => {
        const x = f[key];
        if (x?.outcome === 'sent')
            return { key, label, state: 'done', at: x.at };
        if (x?.outcome === 'failed')
            return { key, label, state: 'failed', at: x.at, note: `did not go (try ${x.attempts ?? 1} of ${exports.FOLLOW_UP.max_attempts}): ${x.error}` };
        if (stopNote || inv.unresponsive_at)
            return { key, label, state: 'stopped', at: null, note: stopNote ?? 'not sent' };
        return { key, label, state: 'due', at: dueMs === null ? null : new Date(dueMs).toISOString() };
    };
    const fu1Due = start === null ? null : start + exports.FOLLOW_UP.first_days * DAY_MS;
    steps.push(step('fu1', 'Reminder 1', fu1Due));
    const fu1At = f.fu1?.at ? Date.parse(f.fu1.at) : null;
    const fu2Due = start === null ? null : Math.max(start + exports.FOLLOW_UP.second_days * DAY_MS, (fu1At ?? fu1Due) + (exports.FOLLOW_UP.second_days - exports.FOLLOW_UP.first_days) * DAY_MS);
    steps.push(step('fu2', 'Reminder 2', fu2Due));
    if (inv.unresponsive_at)
        steps.push({ key: 'unresponsive', label: 'Marked unresponsive', state: 'done', at: inv.unresponsive_at });
    else if (stopNote)
        steps.push({ key: 'unresponsive', label: 'Marked unresponsive', state: 'stopped', at: null, note: stopNote });
    else {
        const fu2At = f.fu2?.at ? Date.parse(f.fu2.at) : null;
        const due = start === null ? null : Math.max(start + exports.FOLLOW_UP.unresponsive_days * DAY_MS, (fu2At ?? fu2Due) + (exports.FOLLOW_UP.unresponsive_days - exports.FOLLOW_UP.second_days) * DAY_MS);
        steps.push({ key: 'unresponsive', label: 'Marked unresponsive', state: 'due', at: due === null ? null : new Date(due).toISOString(), note: 'if they have not answered' });
    }
    return steps;
}
