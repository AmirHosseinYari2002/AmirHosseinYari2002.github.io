// TRACE · Task C — site configuration.
// apiUrl:       the Google Apps Script web-app URL (ends in /exec) of backend/Code.gs.
//               Leave empty to run in local-only mode: answers stay in this browser and are downloaded by hand.
// contactEmail: shown to annotators for questions (leave empty to hide).
// files:        the data files the site loads. Replacing data/items.json is the only step needed to run the real study.
// dataEpoch:   change it to start everyone afresh (saved progress of another epoch is ignored); then clear the Sheet.
window.TASK_CONFIG = {
  dataEpoch: '2026-12-17b',
  apiUrl: 'https://script.google.com/macros/s/AKfycbxqRwiGFWndFGx3PW6rsf6Ru8gFo1-6OFKwkHOtxLl4fzPmAxm9FZ9anJYUynmf7F1mcw/exec',
  contactEmail: '',
  files: {
    items: 'data/items.json',
    assignments: 'data/assignments.json',
    questions: 'data/questions.json',
    guidelines: 'data/guidelines.md',
    practiceKey: 'data/practice_key.json',
    trajectories: 'data/trajectories.json'
  }
};
