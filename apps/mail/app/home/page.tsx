import { redirect } from 'react-router';

/** "/home" was Zero's landing page; it goes to sign-in, which sends a signed-in person on to the inbox. */
export function clientLoader() {
  throw redirect('/login');
}
