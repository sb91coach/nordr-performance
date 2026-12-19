/*
 * NORDR Performance Enquiry: questionnaire definition.
 * Implements "Performance Enquiry System - Full Questionnaire Specification".
 *
 * One file drives the browser questionnaire, the review screen, server-side
 * validation and the emails, so questions, options and branching can never
 * drift apart. Prices, service descriptions and budget options live in
 * performance-enquiry-settings.js.
 *
 * Question fields
 *   id         Spec identifier (A01, B07a ...). Stored with every answer.
 *   path       'all' | 'individual' | 'organisational'
 *   type       'single' | 'multi' | 'text' | 'longtext' | 'email' | 'url' | 'tel'
 *              | 'scale' | 'date' | 'services' | 'consent'
 *   section    Named section shown above the question
 *   label      The question
 *   help       Optional helper text;  placeholder  optional input placeholder
 *   options    [{ value, label, group?, exclusive? }]
 *   optionsFrom  Question id whose selected options become this question's options
 *   other      Option value that reveals a "please specify" text field
 *   required   true / false
 *   maxLength  Max characters for text answers
 *   scale      { min, max, minLabel, maxLabel } for type 'scale'
 *   showIf     { q, in: [...] } | { q, notIn: [...] } | { q, includes } |
 *              { q, answered: true } | { all: [...] } | { any: [...] }
 *   field      Which summary field this feeds (objectives, services, budget,
 *              timeframe, referral, contactMethod, contactTimes, location)
 */
(function (root, factory) {
  var settings = (typeof module === 'object' && module.exports)
    ? require('./performance-enquiry-settings.js')
    : root.NORDREnquirySettings;
  var def = factory(settings);
  if (typeof module === 'object' && module.exports) module.exports = def;
  else root.NORDREnquiryQuestions = def;
})(typeof self !== 'undefined' ? self : this, function (SETTINGS) {
  'use strict';

  var VERSION = 'performance-enquiry-v1';
  var PRIVACY_NOTICE_VERSION = '2026-12-v3';

  function slug(label) {
    return String(label).toLowerCase()
      .replace(/£/g, 'gbp').replace(/\+/g, 'plus')
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  }

  /** Build options from labels. 'Other' becomes value 'other'. */
  function opts(labels, extra) {
    extra = extra || {};
    return labels.map(function (l) {
      var o = { value: l === 'Other' ? 'other' : slug(l), label: l };
      if (extra.exclusive && extra.exclusive.indexOf(l) !== -1) o.exclusive = true;
      return o;
    });
  }

  function grouped(groups) {
    var out = [];
    groups.forEach(function (g) {
      g.items.forEach(function (l) {
        out.push({ value: l === 'Other' ? 'other' : slug(l), label: l, group: g.name });
      });
    });
    return out;
  }

  var SUPPORT_TYPES = [
    { value: 'individual_coaching', label: 'Individual performance coaching' },
    { value: 'organisational_consultancy', label: 'Organisational human performance consultancy' },
    { value: 'workshops_education', label: 'Workshops and professional education' },
    { value: 'research_collaboration', label: 'Research and collaborative projects' },
    { value: 'technology_systems', label: 'Performance technology and systems development' },
    { value: 'other', label: 'Other' }
  ];

  /** A04 answer -> enquiry pathway. Individual coaching -> B, everything else -> C. */
  function pathwayFor(supportType) {
    if (!supportType) return null;
    return supportType === 'individual_coaching' ? 'individual' : 'organisational';
  }

  var ENQUIRY_TYPES = {
    individual: {
      label: 'Individual Coaching',
      subject: 'NORDR | New Individual Coaching Enquiry',
      routeTo: { agent_id: 'FORGE', role: 'Coaching Manager', division: 'coaching' }
    },
    organisational: {
      label: 'Organisational Consultancy',
      subject: 'NORDR | New Organisational Consultancy Enquiry',
      routeTo: { agent_id: 'VECTOR', role: 'Consultancy Manager', division: 'consultancy' }
    }
  };

  var IND = { q: 'A04', in: ['individual_coaching'] };
  var ADULT = { q: 'B01', notIn: ['under_18'] };
  function ind(extra) { return extra ? { all: [IND, ADULT, extra] } : { all: [IND, ADULT] }; }

  var QUESTIONS = [
    // ------------------------------------------------ Section A
    { id: 'A01', path: 'all', type: 'text', section: 'Initial information', label: 'What is your full name?', required: true, maxLength: 120, autocomplete: 'name' },
    { id: 'A02', path: 'all', type: 'email', section: 'Initial information', label: 'What is your email address?', required: true, maxLength: 160, autocomplete: 'email' },
    { id: 'A03', path: 'all', type: 'text', section: 'Initial information', field: 'location', label: 'Where are you based?', placeholder: 'Town, city or country', required: true, maxLength: 120 },
    { id: 'A04', path: 'all', type: 'single', section: 'Initial information', label: 'What type of support are you interested in?', required: true, other: 'other', options: SUPPORT_TYPES },

    // ------------------------------------------------ Section B: Individual
    { id: 'B01', path: 'individual', type: 'single', section: 'Individual context', label: 'Which age group do you fall within?', required: true,
      showIf: IND, options: opts(['Under 18', '18-24', '25-34', '35-44', '45-54', '55-64', '65+']) },
    { id: 'B02', path: 'individual', type: 'single', section: 'Individual context', label: 'Which best describes your current performance environment?', required: true, other: 'other', showIf: ind(),
      options: opts(['Military or defence', 'Police or law enforcement', 'Fire and rescue', 'Emergency services', 'Competitive sport', 'Business or professional environment', 'Physically demanding occupation', 'Recreational training', 'Preparing for selection or assessment', 'Other']) },
    { id: 'B03', path: 'individual', type: 'text', section: 'Individual context', label: 'What is your current occupation or primary sporting discipline?', required: false, maxLength: 160, showIf: ind() },
    { id: 'B04', path: 'individual', type: 'single', section: 'Individual context', label: 'How would you describe your typical working pattern?', required: true, other: 'other', showIf: ind(),
      options: opts(['Regular working hours', 'Shift work', 'Rotating shifts', 'Irregular or unpredictable hours', 'Frequent travel', 'Self-employed', 'Full-time athlete', 'Student', 'Other']) },

    { id: 'B05', path: 'individual', type: 'multi', section: 'Performance objectives', field: 'objectives', label: 'What are your primary performance objectives?', help: 'Select all that apply.', required: true, other: 'other', showIf: ind(),
      options: opts(['Increase maximal strength', 'Improve power and explosiveness', 'Improve aerobic capacity', 'Improve endurance', 'Improve speed and agility', 'Improve body composition', 'Increase muscle mass', 'Improve occupational performance', 'Improve load carriage performance', 'Prepare for selection or assessment', 'Prepare for competition', 'Improve physical resilience and durability', 'Improve recovery and fatigue management', 'Improve general physical capability', 'Establish a structured training approach', 'Other']) },
    { id: 'B06', path: 'individual', type: 'single', section: 'Performance objectives', field: 'objectives', label: 'Which of these objectives is your highest priority?', required: true, optionsFrom: 'B05', showIf: ind({ q: 'B05', answered: true }) },
    { id: 'B07', path: 'individual', type: 'single', section: 'Performance objectives', label: 'Are you working towards a specific event, assessment or performance standard?', required: true, showIf: ind(),
      options: opts(['Yes', 'No', 'Not currently, but potentially in the future']) },
    { id: 'B07a', path: 'individual', type: 'longtext', section: 'Performance objectives', label: 'What are you preparing for?', required: true, maxLength: 1000, showIf: ind({ q: 'B07', in: ['yes'] }) },
    { id: 'B07b', path: 'individual', type: 'date', section: 'Performance objectives', field: 'timeframe', fieldLabel: 'Event or assessment date', label: 'When is the event or assessment?', help: 'An approximate date is fine.', required: true, showIf: ind({ q: 'B07', in: ['yes'] }) },
    { id: 'B08', path: 'individual', type: 'longtext', section: 'Performance objectives', field: 'objectives', label: 'What would you like to achieve over the next 6-12 months?', required: true, maxLength: 2000, showIf: ind() },

    { id: 'B09', path: 'individual', type: 'single', section: 'Current training status', label: 'How would you describe your training experience?', required: true, showIf: ind(),
      options: opts(['Beginner', 'Recreationally active', 'Intermediate', 'Experienced', 'Advanced or competitive']) },
    { id: 'B10', path: 'individual', type: 'single', section: 'Current training status', label: 'How many days per week do you currently train?', required: true, showIf: ind(),
      options: opts(['None', '1-2 days', '3-4 days', '5-6 days', '7 days']) },
    { id: 'B11', path: 'individual', type: 'multi', section: 'Current training status', label: 'What does your current training consist of?', help: 'Select all that apply.', required: true, other: 'other', showIf: ind(),
      options: opts(['Strength training', 'Power or plyometric training', 'Running', 'Cycling', 'Swimming', 'Conditioning', 'Load carriage', 'Combat sports', 'Team sports', 'Mobility and flexibility', 'Occupational physical training', 'No structured training', 'Other'], { exclusive: ['No structured training'] }) },
    { id: 'B12', path: 'individual', type: 'single', section: 'Current training status', label: 'How is your training currently structured?', required: true, showIf: ind(),
      options: opts(['Self-programmed', 'Following a generic programme', 'Following an individualised programme', 'Working with a coach', 'Structured through my occupation', 'No consistent structure']) },
    { id: 'B13', path: 'individual', type: 'scale', section: 'Current training status', label: 'How would you rate your current physical performance relative to your goals?', required: true, showIf: ind(),
      scale: { min: 1, max: 10, minLabel: 'Considerably below where I need to be', maxLabel: 'Meeting or exceeding my requirements' } },
    { id: 'B14', path: 'individual', type: 'multi', section: 'Current training status', label: 'Do you currently track any performance metrics?', help: 'Select all that apply.', required: false, other: 'other', showIf: ind(),
      options: opts(['Strength or lifting performance', 'Running performance', 'Heart rate', 'Heart rate variability', 'Training load', 'Sleep', 'Recovery or readiness', 'Body composition', 'Occupational performance standards', 'No structured monitoring', 'Other'], { exclusive: ['No structured monitoring'] }) },

    { id: 'B15', path: 'individual', type: 'multi', section: 'Constraints and performance limitations', label: 'What do you believe is currently limiting your performance?', help: 'Select all that apply.', required: true, other: 'other', showIf: ind(),
      options: opts(['Lack of training structure', 'Limited knowledge of training methods', 'Time constraints', 'Work commitments', 'Family commitments', 'Shift patterns', 'Frequent travel', 'Inconsistent training', 'Fatigue', 'Poor recovery', 'Limited equipment or facilities', 'Lack of accountability', 'Difficulty balancing competing objectives', 'Unsure', 'Other'], { exclusive: ['Unsure'] }) },
    { id: 'B16', path: 'individual', type: 'single', section: 'Constraints and performance limitations', label: 'How much time can you realistically commit to training each week?', required: true, showIf: ind(),
      options: opts(['Under 2 hours', '2-4 hours', '4-6 hours', '6-8 hours', '8-10 hours', '10+ hours', 'Variable depending on commitments']) },
    { id: 'B17', path: 'individual', type: 'multi', section: 'Constraints and performance limitations', label: 'What facilities and equipment do you have access to?', help: 'Select all that apply.', required: true, other: 'other', showIf: ind(),
      options: opts(['Fully equipped commercial gym', 'Strength and conditioning facility', 'Home gym', 'Basic free weights', 'Cardiovascular equipment', 'Outdoor training facilities', 'Running track', 'Swimming pool', 'Limited equipment', 'No regular access', 'Other'], { exclusive: ['No regular access'] }) },
    { id: 'B18', path: 'individual', type: 'longtext', section: 'Constraints and performance limitations', label: 'Is there any additional context regarding your lifestyle or commitments that may influence your training?', help: 'Consider working patterns, travel, family commitments and access to facilities. Please do not include detailed medical information at this stage.', required: false, maxLength: 2000, showIf: ind() },

    { id: 'B19', path: 'individual', type: 'single', section: 'Coaching requirements', label: 'Have you previously worked with a performance coach?', required: true, showIf: ind(), options: opts(['Yes', 'No']) },
    { id: 'B19a', path: 'individual', type: 'longtext', section: 'Coaching requirements', label: 'What worked well, and what would you have liked to have been different?', required: false, maxLength: 1500, showIf: ind({ q: 'B19', in: ['yes'] }) },
    { id: 'B20', path: 'individual', type: 'multi', section: 'Coaching requirements', field: 'services', fieldLabel: 'Looking for from a coach', label: 'What are you looking for from a performance coach?', help: 'Select all that apply.', required: true, other: 'other', showIf: ind(),
      options: opts(['Individualised programming', 'Professional guidance and direction', 'Accountability', 'Performance assessment', 'Training data analysis', 'Regular programme adjustments', 'Education and improved understanding', 'Occupational preparation', 'Long-term performance development', 'Support balancing training and lifestyle', 'Other']) },
    { id: 'B21', path: 'individual', type: 'services', section: 'Coaching requirements', field: 'services', fieldLabel: 'Coaching service of interest', label: 'Which coaching service are you most interested in?', help: 'Prices are a guide. We will confirm the most appropriate option with you before anything is agreed.', required: true, showIf: ind() },
    { id: 'B22', path: 'individual', type: 'single', section: 'Coaching requirements', field: 'budget', label: 'What monthly investment are you comfortable making towards your performance?', required: true, showIf: ind(), options: SETTINGS.individualBudgets },
    { id: 'B23', path: 'individual', type: 'single', section: 'Coaching requirements', field: 'timeframe', fieldLabel: 'Preferred start', label: 'When are you looking to begin?', required: true, showIf: ind(),
      options: opts(['Immediately', 'Within the next two weeks', 'Within the next month', 'Within the next three months', 'Currently exploring my options']) },
    { id: 'B24', path: 'individual', type: 'longtext', section: 'Coaching requirements', field: 'objectives', label: 'What would a successful coaching experience look like for you?', required: true, maxLength: 2000, showIf: ind() },
    { id: 'B25', path: 'individual', type: 'longtext', section: 'Coaching requirements', label: 'Is there anything else you would like us to understand about your performance requirements?', help: 'Please do not include detailed medical information.', required: false, maxLength: 2000, showIf: ind() },

    // ------------------------------------------------ Section C: Organisational
    { id: 'C01', path: 'organisational', type: 'text', section: 'Organisation profile', label: 'What is the name of your organisation?', required: true, maxLength: 160, autocomplete: 'organization' },
    { id: 'C02', path: 'organisational', type: 'text', section: 'Organisation profile', label: 'What is your position within the organisation?', required: true, maxLength: 120, autocomplete: 'organization-title' },
    { id: 'C03', path: 'organisational', type: 'url', section: 'Organisation profile', label: "What is your organisation's website?", placeholder: 'https://', required: false, maxLength: 200 },
    { id: 'C04', path: 'organisational', type: 'single', section: 'Organisation profile', label: 'Which sector does your organisation operate within?', required: true, other: 'other',
      options: opts(['Defence and security', 'Police and law enforcement', 'Fire and rescue', 'Emergency services', 'Aerospace and aviation', 'Motorsport', 'Professional sport', 'Financial services and trading', 'Corporate and professional services', 'Industrial and manufacturing', 'Logistics and transport', 'Healthcare', 'Education and research', 'Technology', 'Other']) },
    { id: 'C05', path: 'organisational', type: 'single', section: 'Organisation profile', label: 'Approximately how many people are employed by your organisation?', required: true,
      options: opts(['1-10', '11-50', '51-100', '101-250', '251-500', '501-1,000', '1,000+', 'Unsure']) },
    { id: 'C06', path: 'organisational', type: 'single', section: 'Organisation profile', label: 'Approximately how many individuals could be involved in the proposed project?', required: true,
      options: opts(['1-10', '11-50', '51-100', '101-250', '251-500', '500+', 'To be determined']) },

    { id: 'C07', path: 'organisational', type: 'multi', section: 'Organisational requirements', field: 'services', fieldLabel: 'Areas of support', label: 'What areas of human performance support are you interested in?', help: 'Select all that apply.', required: true, other: 'other',
      options: grouped([
        { name: 'Strategy and organisational development', items: ['Human performance strategy', 'Performance needs analysis', 'Human performance systems review', 'Programme design and implementation', 'Development of internal performance capability'] },
        { name: 'Physical performance', items: ['Physical readiness and occupational capability', 'Performance profiling and assessment', 'Strength and conditioning provision', 'Physical resilience and durability', 'Occupational preparation'] },
        { name: 'Readiness and performance risk', items: ['Fatigue and recovery management', 'Workforce readiness', 'Workforce availability', 'Workload management', 'Performance risk modelling'] },
        { name: 'Data and technology', items: ['Performance monitoring and analytics', 'Dashboard development', 'Decision-support systems', 'Assessment technology', 'AI-supported performance analysis'] },
        { name: 'Research and education', items: ['Workshops and professional development', 'Research collaboration', 'Programme evaluation', 'Evidence reviews', 'Integrated physiological and psychological performance support'] },
        { name: 'Other', items: ['Unsure - seeking specialist guidance', 'Other'] }
      ]) },
    { id: 'C08', path: 'organisational', type: 'single', section: 'Organisational requirements', field: 'services', fieldLabel: 'Highest priority area', label: 'Which area represents your highest priority?', required: true, optionsFrom: 'C07', showIf: { q: 'C07', answered: true } },
    { id: 'C09', path: 'organisational', type: 'longtext', section: 'Organisational requirements', field: 'objectives', fieldLabel: 'Primary challenge or opportunity', label: 'What is the primary challenge or opportunity you are looking to address?', help: 'Describe the current situation, why it matters and what prompted this enquiry.', required: true, maxLength: 3000 },
    { id: 'C10', path: 'organisational', type: 'multi', section: 'Organisational requirements', label: 'What are the consequences of not addressing this challenge?', help: 'Select all that apply.', required: false, other: 'other',
      options: opts(['Reduced individual performance', 'Reduced organisational performance', 'Reduced workforce availability', 'Increased fatigue', 'Increased physical performance risk', 'Reduced occupational capability', 'Inefficient resource allocation', 'Financial or productivity implications', 'Inconsistent decision-making', 'Limited visibility of performance', 'Missed development opportunities', 'Currently unknown', 'Other'], { exclusive: ['Currently unknown'] }) },
    { id: 'C11', path: 'organisational', type: 'longtext', section: 'Organisational requirements', label: 'What prompted your organisation to explore human performance support at this time?', required: false, maxLength: 2000 },

    { id: 'C12', path: 'organisational', type: 'single', section: 'Existing performance provision', label: 'Does your organisation currently have a structured human performance provision?', required: true,
      options: opts(['No formal provision', 'Informal or limited provision', 'Established provision requiring development', 'Established multidisciplinary performance team', 'Currently developing a new provision', 'Unsure']) },
    { id: 'C13', path: 'organisational', type: 'multi', section: 'Existing performance provision', label: 'What specialist resources are currently available internally?', help: 'Select all that apply.', required: false, other: 'other',
      options: opts(['Strength and conditioning practitioners', 'Human performance practitioners', 'Physiotherapists', 'Occupational health professionals', 'Psychologists', 'Nutrition specialists', 'Medical professionals', 'Data analysts', 'Learning and development professionals', 'External consultants', 'No dedicated specialists', 'Unsure', 'Other'], { exclusive: ['No dedicated specialists', 'Unsure'] }) },
    { id: 'C14', path: 'organisational', type: 'multi', section: 'Existing performance provision', label: 'What performance information does your organisation currently collect?', help: 'Select all that apply. Please do not share the information itself.', required: true, other: 'other',
      options: opts(['Physical assessment data', 'Occupational performance data', 'Training and workload data', 'Injury and absence information', 'Fatigue and recovery information', 'Workforce readiness indicators', 'Psychological or behavioural performance indicators', 'Productivity and organisational metrics', 'Employee feedback', 'No structured performance data', 'Unsure', 'Other'], { exclusive: ['No structured performance data', 'Unsure'] }) },
    { id: 'C15', path: 'organisational', type: 'multi', section: 'Existing performance provision', label: 'How is this information currently managed?', help: 'Select all that apply.', required: false, other: 'other',
      options: opts(['Spreadsheets', 'Existing performance software', 'HR or workforce management systems', 'Internal dashboards', 'External service providers', 'Manual records', 'Multiple disconnected systems', 'No centralised system', 'Unsure', 'Other'], { exclusive: ['Unsure'] }) },
    { id: 'C16', path: 'organisational', type: 'scale', section: 'Existing performance provision', label: 'How effectively does your organisation translate performance information into actionable decisions?', required: false,
      scale: { min: 1, max: 10, minLabel: 'Limited visibility or application', maxLabel: 'Highly effective and integrated decision-making' } },
    { id: 'C17', path: 'organisational', type: 'multi', section: 'Existing performance provision', label: 'What do you believe are the main limitations of your current provision?', help: 'Select all that apply.', required: false, other: 'other',
      options: opts(['Lack of specialist expertise', 'Limited resources', 'Limited funding', 'Lack of strategic direction', 'Inconsistent assessment methods', 'Limited performance monitoring', 'Fragmented data', 'Limited integration between departments', 'Difficulty demonstrating impact', 'Lack of actionable insights', 'Limited staff engagement', 'Unsure', 'Other'], { exclusive: ['Unsure'] }) },

    { id: 'C18', path: 'organisational', type: 'multi', section: 'Desired outcomes', field: 'objectives', fieldLabel: 'Desired outcomes', label: 'What outcomes would you like this engagement to achieve?', help: 'Select all that apply.', required: true, other: 'other',
      options: opts(['Improved individual performance', 'Improved workforce readiness', 'Improved occupational capability', 'Improved workforce availability', 'Improved physical resilience', 'Improved fatigue and recovery management', 'Improved decision-making', 'Improved organisational performance', 'Improved use of performance information', 'More effective resource allocation', 'Development of internal performance capability', 'Evaluation of existing provision', 'Establishment of measurable performance standards', 'Improved return on performance investment', 'Development of a scalable performance system', 'Other']) },
    { id: 'C19', path: 'organisational', type: 'longtext', section: 'Desired outcomes', field: 'objectives', fieldLabel: 'Definition of success', label: 'How would your organisation define a successful outcome?', help: 'Consider measurable outcomes, organisational objectives and practical improvements.', required: true, maxLength: 3000 },
    { id: 'C20', path: 'organisational', type: 'longtext', section: 'Desired outcomes', label: 'Are there any existing organisational targets or KPIs that this project should support?', help: 'Please do not include confidential or commercially sensitive data.', required: false, maxLength: 2000 },

    { id: 'C21', path: 'organisational', type: 'multi', section: 'Project scope and commercial requirements', field: 'services', fieldLabel: 'Engagement type', label: 'What type of engagement are you considering?', help: 'Select all that apply.', required: true,
      options: opts(['Initial discovery consultation', 'Human performance audit', 'Organisational needs analysis', 'Pilot project', 'Defined consultancy project', 'Ongoing consultancy partnership', 'Performance programme delivery', 'Workshop or educational delivery', 'Technology or systems development', 'Research collaboration', 'Open to recommendations']) },
    { id: 'C22', path: 'organisational', type: 'single', section: 'Project scope and commercial requirements', field: 'services', fieldLabel: 'Delivery model', label: 'What delivery model would be most appropriate?', required: false,
      options: opts(['On-site', 'Remote', 'Hybrid', 'Multiple locations', 'To be determined']) },
    { id: 'C23', path: 'organisational', type: 'single', section: 'Project scope and commercial requirements', field: 'budget', label: 'What is your anticipated project budget?', required: true, options: SETTINGS.organisationalBudgets },
    { id: 'C24', path: 'organisational', type: 'single', section: 'Project scope and commercial requirements', field: 'timeframe', label: 'What is your anticipated project timeframe?', required: true,
      options: opts(['Immediate requirement', 'Within one month', 'Within three months', 'Within six months', 'Within twelve months', 'Exploratory stage']) },
    { id: 'C25', path: 'organisational', type: 'single', section: 'Project scope and commercial requirements', label: 'What is your involvement in the decision-making process?', required: true, other: 'other',
      options: opts(['Primary decision-maker', 'Budget holder', 'Project lead', 'Internal stakeholder', 'Researching on behalf of the organisation', 'Procurement representative', 'External partner', 'Other']) },
    { id: 'C26', path: 'organisational', type: 'longtext', section: 'Project scope and commercial requirements', label: 'Are there any procurement, governance or operational requirements that should be considered?', required: false, maxLength: 2000 },
    { id: 'C27', path: 'organisational', type: 'single', section: 'Project scope and commercial requirements', label: 'Are you currently exploring support from other providers?', required: false,
      options: opts(['Yes', 'No', 'Prefer not to disclose']) },
    { id: 'C28', path: 'organisational', type: 'longtext', section: 'Project scope and commercial requirements', label: 'Is there any additional information that would help us understand your organisation or proposed project?', help: 'Please do not include classified, confidential, commercially sensitive or identifiable employee information.', required: false, maxLength: 3000 },

    // ------------------------------------------------ Section D
    { id: 'D01', path: 'all', type: 'single', section: 'Contact and submission', field: 'referral', label: 'How did you hear about NORDR Performance?', required: true, other: 'other',
      options: opts(['Instagram', 'LinkedIn', 'NORDR Performance website', 'NORDR Org System Check', 'Compounding Trust', 'Professional referral', 'Existing client', 'Professional network', 'Online search', 'Event or conference', 'Other']).map(function (o) {
        // Keep the stored value from before the rename to "Org System Check".
        return o.label === 'NORDR Org System Check' ? { value: 'nordr_system_check', label: o.label } : o;
      }) },
    { id: 'D02', path: 'all', type: 'single', section: 'Contact and submission', field: 'contactMethod', label: 'What is your preferred method of contact?', required: true,
      options: opts(['Email', 'Telephone', 'Video consultation']) },
    { id: 'D02a', path: 'all', type: 'tel', section: 'Contact and submission', label: 'What is your contact number?', help: 'Include the country code if you are outside the UK.', required: true, maxLength: 30, autocomplete: 'tel', showIf: { q: 'D02', in: ['telephone'] } },
    { id: 'D03', path: 'all', type: 'multi', section: 'Contact and submission', field: 'contactTimes', label: 'When is the most convenient time to contact you?', help: 'Select all that apply.', required: false,
      options: opts(['Weekday mornings', 'Weekday afternoons', 'Weekday evenings', 'Weekends', 'Flexible'], { exclusive: ['Flexible'] }) },
    { id: 'D04', path: 'all', type: 'consent', section: 'Contact and submission', label: 'Privacy and communications', required: true }
  ];

  var CONSENT_TEXT = {
    privacy: 'I confirm that I have read the NORDR Performance privacy notice and understand that the information provided will be used to assess and respond to my enquiry.',
    marketing: 'I would like to receive occasional research updates, educational content and information about NORDR Performance services.'
  };

  var BY_ID = {};
  QUESTIONS.forEach(function (q) { BY_ID[q.id] = q; });

  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v == null || v === '') return [];
    return [v];
  }

  function evaluate(cond, answers) {
    if (!cond) return true;
    if (cond.all) return cond.all.every(function (c) { return evaluate(c, answers); });
    if (cond.any) return cond.any.some(function (c) { return evaluate(c, answers); });
    var v = answers[cond.q];
    if (cond.in) return asArray(v).some(function (x) { return cond.in.indexOf(x) !== -1; });
    if (cond.notIn) return asArray(v).length > 0 && !asArray(v).some(function (x) { return cond.notIn.indexOf(x) !== -1; });
    if (cond.includes) return asArray(v).indexOf(cond.includes) !== -1;
    if (cond.answered) return asArray(v).length > 0;
    return true;
  }

  /** Options for a question, resolving dynamic options from an earlier answer. */
  function optionsFor(q, answers, others) {
    if (q.type === 'services') {
      return SETTINGS.coachingServices.map(function (s) { return { value: s.value, label: s.name }; });
    }
    if (!q.optionsFrom) return q.options || [];
    var src = BY_ID[q.optionsFrom];
    var picked = asArray(answers && answers[q.optionsFrom]);
    return (src.options || []).filter(function (o) { return picked.indexOf(o.value) !== -1; }).map(function (o) {
      var label = o.label;
      if (src.other && o.value === src.other && others && others[src.id]) label = 'Other: ' + others[src.id];
      return { value: o.value, label: label };
    });
  }

  /** Questions the respondent should see, in order, given their answers so far. */
  function visibleQuestions(answers) {
    answers = answers || {};
    var pathway = pathwayFor(answers.A04);
    return QUESTIONS.filter(function (q) {
      if (q.path !== 'all' && q.path !== pathway) return false;
      if (q.section === 'Contact and submission' && !pathway) return false;
      return evaluate(q.showIf, answers);
    });
  }

  function optionLabel(q, value, answers, others) {
    var list = optionsFor(q, answers || {}, others);
    for (var i = 0; i < list.length; i++) if (list[i].value === value) return list[i].label;
    return String(value);
  }

  function serviceByValue(value) {
    for (var i = 0; i < SETTINGS.coachingServices.length; i++) {
      if (SETTINGS.coachingServices[i].value === value) return SETTINGS.coachingServices[i];
    }
    return null;
  }

  function formatPrice(s) {
    if (!s || s.price == null) return '';
    return '£' + s.price + (s.period ? ' ' + s.period : '');
  }

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  /** Human-readable answer for review screens, emails and records. */
  function displayAnswer(q, value, answers, others) {
    if (value == null || value === '') return '';
    others = others || {};
    if (q.type === 'single') {
      if (q.optionsFrom && value === 'other' && others[q.optionsFrom]) return 'Other: ' + others[q.optionsFrom];
      var s = optionLabel(q, value, answers, others);
      if (q.other && value === q.other && others[q.id]) s += ': ' + others[q.id];
      return s;
    }
    if (q.type === 'multi') {
      return asArray(value).map(function (v) {
        var l = optionLabel(q, v, answers, others);
        if (q.other && v === q.other && others[q.id]) l += ': ' + others[q.id];
        return l;
      }).join('; ');
    }
    if (q.type === 'services') {
      var svc = serviceByValue(value);
      if (!svc) return String(value);
      return svc.name + (svc.price != null ? ' (' + formatPrice(svc) + ')' : '') + ' - ' + svc.summary;
    }
    if (q.type === 'scale') return value + ' / ' + q.scale.max;
    if (q.type === 'date') {
      if (!value || typeof value !== 'object') return '';
      if (value.mode === 'unknown') return 'Not known yet';
      if (value.mode === 'approx') {
        var p = String(value.value || '').split('-');
        var m = MONTHS[Number(p[1]) - 1];
        return 'Approximately ' + (m ? m + ' ' : '') + p[0];
      }
      var d = String(value.value || '').split('-');
      return Number(d[2]) + ' ' + (MONTHS[Number(d[1]) - 1] || '') + ' ' + d[0];
    }
    return String(value);
  }

  return {
    VERSION: VERSION,
    PRIVACY_NOTICE_VERSION: PRIVACY_NOTICE_VERSION,
    SETTINGS: SETTINGS,
    SUPPORT_TYPES: SUPPORT_TYPES,
    ENQUIRY_TYPES: ENQUIRY_TYPES,
    CONSENT_TEXT: CONSENT_TEXT,
    QUESTIONS: QUESTIONS,
    BY_ID: BY_ID,
    pathwayFor: pathwayFor,
    evaluate: evaluate,
    optionsFor: optionsFor,
    visibleQuestions: visibleQuestions,
    optionLabel: optionLabel,
    displayAnswer: displayAnswer,
    serviceByValue: serviceByValue,
    formatPrice: formatPrice
  };
});
