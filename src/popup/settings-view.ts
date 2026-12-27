/** The settings: what is always so and what the seller chooses, which browser sends, and the account it is linked to. */
import type { PopupState, Settings } from '../messages.ts';
import { chip, switchControl } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { formatTime } from '../ui/format.ts';
import { avatar, button, eyebrow, lockLine, soon, textButton } from './parts.ts';
import type { PopupActions } from './types.ts';

function section(label: string, ...children: readonly (HTMLElement | null)[]): HTMLElement {
  return h('section', { class: 'popup-section' }, eyebrow(label), ...children);
}

function row(label: string, sub: string | null, side: HTMLElement): HTMLElement {
  return h(
    'div',
    { class: 'popup-setting' },
    h(
      'span',
      { class: 'popup-setting-text' },
      h('span', { class: 'popup-setting-name' }, label),
      sub === null ? null : h('span', { class: 'popup-setting-sub' }, sub),
    ),
    side,
  );
}

/** Drawn as a switch, and no choice: turning it off would let a sale go wrong. */
const always = () => chip('mint', 'Always');

function device(on: boolean, name: string, sub: string, side: HTMLElement | null): HTMLElement {
  return h(
    'div',
    { class: 'popup-device', attrs: { 'data-on': String(on) } },
    h('span', { class: 'popup-device-mark', attrs: { 'aria-hidden': 'true' } }),
    h(
      'span',
      { class: 'popup-setting-text' },
      h('span', { class: 'popup-setting-name' }, name),
      h('span', { class: 'popup-setting-sub' }, sub),
    ),
    side,
  );
}

export function settingsView(
  state: PopupState,
  development: HTMLElement | null,
  actions: PopupActions,
): HTMLElement {
  let current = state.settings;
  const toggle = (
    label: string,
    sub: string | null,
    checked: boolean,
    change: (value: boolean) => Partial<Settings>,
  ) =>
    row(
      label,
      sub,
      switchControl(label, checked, (value) => {
        current = { ...current, ...change(value) };
        actions.saveSettings(current);
      }),
    );
  const paused = state.paired ? state.pausedUntil : null;
  const pause = button(
    'small',
    paused === null ? 'Pause sending for 1 hour' : 'Resume sending',
    () => {
      actions.pause(paused === null);
    },
    { testId: 'pause', disabled: !state.paired },
  );
  pause.classList.add('popup-pause');
  const seller = state.paired ? (state.popup?.seller ?? null) : null;
  return h(
    'div',
    { class: 'popup-body', attrs: { 'data-testid': 'settings' } },
    h(
      'div',
      { class: 'popup-scroll popup-settings' },
      section(
        'Sending offers',
        h(
          'p',
          { class: 'popup-section-text' },
          paused === null
            ? 'Sent within a minute of a sale. You confirm each in the Steam app.'
            : `Paused until ${formatTime(new Date(paused))}. You can still send each yourself.`,
        ),
        row(
          'Keep running in the background',
          'Sends offers while the browser is open, even with no Floatline tab',
          always(),
        ),
        row('One offer per buyer', 'Skins sold to the same buyer go in one offer', soon()),
        row(
          'Cancel offers that run out of time',
          'So a skin isn’t stuck in an old offer',
          always(),
        ),
        pause,
      ),
      section(
        'Notifications',
        toggle('A skin sold', 'With the offer we’re sending', current.notifyItemSold, (value) => ({
          notifyItemSold: value,
        })),
        toggle(
          'Offer to confirm in the Steam app',
          'With the time you have',
          current.notifyToConfirm,
          (value) => ({ notifyToConfirm: value }),
        ),
        toggle('Buyer accepted', 'And when it pays', current.notifyBuyerAccepted, (value) => ({
          notifyBuyerAccepted: value,
        })),
        toggle('Paid to your balance', 'One alert per payout', current.notifyPaid, (value) => ({
          notifyPaid: value,
        })),
      ),
      section(
        'On Steam pages',
        toggle('Float and price on my inventory', null, current.inventoryOverlay, (value) => ({
          inventoryOverlay: value,
        })),
      ),
      state.paired
        ? section(
            'Devices',
            h(
              'p',
              { class: 'popup-section-text' },
              'Only one browser sends offers, so nothing goes out twice.',
            ),
            device(true, `This browser · ${state.browser}`, 'Sends offers · seen now', null),
            device(false, 'A second browser', 'Stands by, and takes over when you choose', soon()),
          )
        : null,
      development,
      state.paired
        ? section(
            'Account',
            h(
              'div',
              { class: 'popup-linked' },
              avatar(30, seller?.displayName ?? null, seller?.avatarUrl ?? null),
              h(
                'span',
                { class: 'popup-linked-name' },
                seller?.displayName ?? 'Your Floatline account',
              ),
              textButton('Unlink', actions.disconnect, 'coral'),
            ),
          )
        : null,
    ),
    lockLine(
      h('b', {}, 'We never see your Steam password.'),
      ' While you sell, Floatline gets a Steam token that ends within a day, to see the offers and trades of your sales.',
    ),
  );
}
