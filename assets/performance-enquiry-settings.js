/*
 * NORDR Performance Enquiry: configurable website settings.
 *
 * Edit this file to change coaching services, prices, descriptions and budget
 * options. The questionnaire, the review screen, the server-side validation
 * and the notification emails all read from here, so nothing else needs to
 * change. Prices are shown to respondents as guidance only; nothing in the
 * enquiry is a binding quotation.
 */
(function (root, factory) {
  var def = factory();
  if (typeof module === 'object' && module.exports) module.exports = def;
  else root.NORDREnquirySettings = def;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  return {
    // Shown on the welcome screen.
    estimatedTime: '5-7 minutes',

    currency: 'GBP',

    // B21 service cards. Keep the codes stable; change anything else freely.
    coachingServices: [
      {
        value: 'base',
        name: 'BASE',
        price: 129,
        period: 'per month',
        summary: 'Structured performance programming with an eight-week programme review cycle.',
        description: 'Designed for individuals seeking professional direction and a structured approach to training.'
      },
      {
        value: 'precision',
        name: 'PRECISION',
        price: 159,
        period: 'per month',
        summary: 'Individualised performance programming with a four-week review cycle.',
        description: 'Designed for individuals requiring greater individualisation and more frequent programme adjustments.'
      },
      {
        value: 'edge',
        name: 'EDGE',
        price: 199,
        period: 'per month',
        summary: 'Individualised performance coaching with weekly programme reviews.',
        description: 'Designed for individuals requiring a higher frequency of performance monitoring and programme adaptation.'
      },
      {
        value: 'unsure',
        name: 'UNSURE',
        price: null,
        period: '',
        summary: 'I would like guidance on the most appropriate coaching option.',
        description: ''
      }
    ],

    // B22
    individualBudgets: [
      { value: 'under_100', label: 'Under £100' },
      { value: '100_150', label: '£100-£150' },
      { value: '150_200', label: '£150-£200' },
      { value: '200_plus', label: '£200+' },
      { value: 'discuss', label: 'Open to discussing the appropriate level of support' }
    ],

    // C23
    organisationalBudgets: [
      { value: 'under_1k', label: 'Under £1,000' },
      { value: '1k_5k', label: '£1,000-£5,000' },
      { value: '5k_15k', label: '£5,000-£15,000' },
      { value: '15k_30k', label: '£15,000-£30,000' },
      { value: '30k_50k', label: '£30,000-£50,000' },
      { value: '50k_plus', label: '£50,000+' },
      { value: 'not_established', label: 'Budget not yet established' },
      { value: 'discuss', label: 'Prefer to discuss' }
    ]
  };
});
