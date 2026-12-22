/**
 * Colours written into the HTML of mail we send. They travel to the recipient's mail app, where the
 * sender's theme means nothing, so they are fixed and kept here, apart from the app's tokens.
 */
export const EMAIL_COLOURS = {
  /** Gmail's own quote rule, so replies thread the same way in every client. */
  quoteBorder: 'rgb(204,204,204)',
  /** What most people read mail on, for showing how a signature looks to them. */
  paper: 'white',
  ink: 'black',
};
