/**
 * What a seller agrees to by connecting the extension, in the words the Floatline site has beside the press that
 * makes a pairing code; the site records which wording it was. Here it stands beside the code's field, after what the
 * extension gives Floatline of their Steam sign-in. A test in Floatline's own repository holds the two to the same words.
 */
import { SITE_PATHS, siteUrl } from './site-paths.ts';
import { h } from './ui/dom.ts';

export const AGREEMENT =
  'Floatline’s staff can open what the extension reports and what we read on Steam for your sales: your offers to the buyer and trades with them, their times, the items in them and the buyer’s Steam account. They do so to settle or help with a sale, for security, or where the law requires it. By connecting you agree.';

/** The most sensitive thing it sends (`background/steam/sight.ts`), said before anybody agrees. */
export const GIVES_A_TOKEN =
  'While you sell, the extension gives Floatline a Steam token that ends within a day, to see your offers and trades.';

export function agreementNote(siteOrigin: string, className: string): HTMLElement {
  return h(
    'p',
    { class: className, attrs: { 'data-testid': 'agreement' } },
    `${GIVES_A_TOKEN} ${AGREEMENT} `,
    h(
      'a',
      {
        attrs: {
          href: siteUrl(siteOrigin, SITE_PATHS.privacy),
          target: '_blank',
          rel: 'noreferrer',
        },
      },
      'Privacy',
    ),
  );
}
