<p align="center"><img src="assets/icons-toolbar/icon-128.png" width="72" height="72" alt=""></p>
<h1 align="center">Floatline Trader</h1>
<p align="center">Sends the Steam trade offer when your CS2 item sells on Floatline.</p>
<p align="center">
  <code>Chrome, Edge, Brave 111+</code> <code>Manifest V3</code> <code>MIT</code> <code>No analytics</code>
</p>

Floatline Trader is the browser extension for people who sell CS2 items on
[Floatline](https://floatline.net). When an item sells, it sends the trade offer from your own browser
and tells Floatline what became of it.

**It is not in the Chrome Web Store yet.**

Everything it reads and sends is listed here, with the file to check it in.

## How it works

1. **You connect it.** On Floatline: Account › Trading setup › Connect the extension. Steam in this
   browser has to be signed in as the account you sell from. Beside the button stands what you agree to:
   Floatline's staff can open the record of your sales ([PRIVACY.md](PRIVACY.md#who-at-floatline-can-see-it)).
2. **An item sells.** While the browser is open, the extension sends one offer: exactly the sold item, to the
   buyer, asking for nothing, with `Floatline sale FL-XXXXXX` as the message. If Steam would hold the
   trade on either side, it sends nothing and says so.
3. **You confirm it** in the Steam Mobile app, or from Steam's email if your account has no app. Check the item and
   who it goes to. The extension cannot confirm for you.
4. **It follows the offer** and the trade on Steam. The popup shows where each sale stands, and the toolbar's badge
   how many offers are still to be sent or confirmed, or a red mark when Steam or your trading setup needs you. On Steam's
   API key page it has that mark too, for the scam it warns of there.

You can pause the sending for an hour, in the popup's settings: the toolbar's button is gray meanwhile, unless it has the red
mark. The extension still follows your sales and cancels what is over. A Send you press yourself still goes, and so does the
offer of a sale whose time would run out within half an hour of the pause's end.

Its notifications tell you of a sale, an offer to confirm, a buyer who accepted and a payout, each with a switch in the
settings; and of an offer that did not go, one it canceled and listings that are hidden. A press on one opens the sale or
your listings on Floatline, or Steam where that is what needs you.

What has "Soon" on it, in the popup and on the welcome page, is not built yet.

On your own Steam inventory it also shows each item's float and Floatline price. You can switch that
off. And on Steam's API key page it warns of a scam: sites that have you make a key, to cancel your real trade offers with
it. Floatline never needs one.

**What has been seen on the real Steam:** connecting, sending an offer, its confirmation on the phone, the buyer
accepting it, the floats, prices and panel on your inventory, and the warning on the API key page of an account that has a
key. **Not yet seen there**, and tested against a stand-in for Steam only: canceling an offer, noticing a reversed trade,
revoking a key, the key page of an account that has none, and the inventory's panel in a narrow window.

## What it may touch

The manifest is made by [`src/manifest.ts`](src/manifest.ts).
[`test/manifest.test.ts`](test/manifest.test.ts) fails if anything is added.

| Permission                                                             | Why                                                                                                                                                                        |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                                                              | Your settings, what it last saw of your sales, and what it sent for each                                                                                                   |
| `alarms`                                                               | To look at your sales while the browser is open: twice a minute, or once before Chrome 120                                                                                 |
| `notifications`                                                        | To tell you of a sale, of an offer to confirm, of one the buyer accepted, of one that did not go, of one it canceled, of a payout, and that your listings are hidden       |
| `cookies`                                                              | To read two cookies of steamcommunity.com: your sign-in and its session id. None are changed                                                                               |
| `declarativeNetRequestWithHostAccess`                                  | To set the two headers Steam asks for on the extension's own send and cancel requests                                                                                      |
| Floatline's API                                                        | To read your sales, to report their offers and, while Floatline asks for one, to send the token described below                                                            |
| `https://steamcommunity.com/*`                                         | To read who is signed in, check the buyer's offer page, and send or cancel a sale's offer                                                                                  |
| `https://api.steampowered.com/*`                                       | To read your sent offers and your trade history                                                                                                                            |
| Scripts on Steam's new offer, sent offers, inventory and API key pages | A panel that checks an offer you send by hand, a mark on a sale's offer with a button to cancel it, float and price, and a warning of a scam with a button to revoke a key |
| Messages from Floatline's site                                         | So that the site you are signed in to can hand over a pairing code, say that a sale changed, ask for a sale's offer to be sent, and ask whether you may make it by hand    |

It has no access to any other site or any other site's cookies, and no `tabs`, `scripting` or `webRequest`
permission. Only the code in the package runs. The popup and the welcome page also load stylesheets of fonts from
two other hosts ([below](#what-leaves-your-browser)).

## Your Steam sign-in

The extension acts on Steam as you, so this is the part to read.

- **It never sees your password**, and it cannot reach the sign-in that keeps you signed in to Steam for
  months: that is kept for another address, which it has no permission for.
- **On Steam** it uses your session as Steam's own pages do. Your session id is never sent to Floatline.
- **While Floatline asks for one, it sends Floatline the access token of your Steam sign-in.** Steam makes this
  token for about a day. Floatline asks while you have something for sale or a sale under way, and for an hour
  after you try to list an item that has no float, since only Steam can tell of such an item. When Floatline says
  that it needs none, none is sent.

What to know about that token:

- **Why:** only you can see your offers and trades. With the token, Floatline's server asks Steam whether
  a sale's offer was accepted and whether its trade was reversed.
- **What the server does with it:** it reads your sent offers and your trades, for your sales. It sends,
  accepts and cancels nothing, and changes nothing at Steam. Offers and trades that have nothing to do with a
  sale are passed over and not kept.
- **What it could do in the wrong hands:** whoever holds it is signed in to Steam's community as you until it
  ends. It cannot make another of itself. A trade still waits for your confirmation where Steam asks for one: in
  the app, or by email on an account without it.
- **How it is kept:** encrypted, and deleted when it ends. Sooner when you disconnect the extension or have
  nothing left to sell.

**The server is not here, so these are Floatline's word:** what it does with the token and how it keeps it, when it
asks for one, how long it follows a sale, what its staff can open, and what has been seen on the real Steam. What
leaves your browser you can check: one file sends the token, [`sight.ts`](src/background/steam/sight.ts), and
[`test/steam-session-leak.test.ts`](test/steam-session-leak.test.ts) reads the source and fails if another file opens
your session.

To have Steam make the next token, the extension may open a page of Steam's behind your tab, about once
a day, and close it again. That can be Steam's sign-in page: the extension only opens it, has no permission
there and reads nothing of it.

## What it reads on Steam's pages

- **The new trade offer page**, only for one of your sales: who the offer goes to, what is in it, its message,
  whether Steam would hold the trade, and what Steam answers when it is sent.
- **Your sent offers**: each offer's number, whether it waits for the Steam app, and whether it can be canceled.
- **Your own inventory**: each CS2 item's id. Whose it is stands in the page's own scripts, which
  it searches for that one word. On anyone else's inventory it does nothing more.
- **Steam's API key page**: only whether there is a key to revoke, never the key. "Revoke my key" presses Steam's own
  button, and only when you press it. Nothing of this page is kept or sent
  ([`src/steam/api-key/`](src/steam/api-key/)).

None of these scripts reads your session or the extension's token:
[`test/isolation.test.ts`](test/isolation.test.ts) looks through each, as it is built, for the names of both.

## What leaves your browser

**To Floatline**, from the background worker only ([`src/api/client.ts`](src/api/client.ts)). Each request
says the extension's version, and once you are connected carries its own token.

| When                     | What                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| You connect              | The pairing code, a name for the browser ("Chrome on macOS") and the SteamID signed in to Steam, whoever's it is                                                      |
| An offer was sent        | The offer's number, the buyer's account number, the item's id, and what still has to confirm it                                                                       |
| While a sale is followed | Its offers and trades: their numbers, state and times, the other account, the items' ids, and your SteamID ([`select.ts`](src/background/steam/select.ts) picks them) |
| An offer was canceled    | That it was                                                                                                                                                           |
| While Floatline asks     | The access token above. If Steam is signed in as somebody else: that it is, not who                                                                                   |
| You disconnect           | Nothing: it ends the extension's token                                                                                                                                |

It also reads from Floatline: your balance, your sales (the open ones, and those paid within three days) and how many
listings you have for sale, for the popup, the toolbar's badge and the notifications; the sale to send, with the buyer's
trade link; and prices for your inventory.

**To Steam** ([`src/background/steam/web.ts`](src/background/steam/web.ts)): reads of your sent offers, your
trade history, the buyer's offer page and, when the cookies do not give your session, or Steam does not take the
token in them, gives no answer or sends a page on, up to three pages of yours: the home page, your trade history and the
page where you edit your profile. And two requests that change something, sending a sale's offer and canceling one.

It reads all your sent offers and trades to find those of your sales. It asks Steam for them only while Floatline has a
sale of yours to follow: one that is open and, for up to 14 days, one that ended with the buyer's money back, since its
offer could still be accepted.

**What it cancels by itself.** For a sale that is over, **any open offer that gives the sold item to that buyer, one you
made by hand included**: they could otherwise take the item after getting their money back. It tells you of each. Only
one that asks for something in return may be left to you, with a button in the popup. And of several open offers that are
each exactly a sale's, whoever made them, all but one, without telling you. It cancels no other.

**To others:** the popup and the welcome page load their fonts, and the stylesheets that name them, from Google Fonts
and Fontshare. The popup's pictures come from the `https:` addresses Floatline gives, today Steam's image servers.
On Steam's pages the extension loads nothing of its own from anywhere.

[PRIVACY.md](PRIVACY.md) says what is kept, where and for how long.

## What it leaves to you

Which item goes to whom comes from Floatline. The extension checks the rest: one item, from your
tradable inventory, nothing asked back, to the account Floatline named, and no hold by Steam. If
Floatline were wrong, your confirmation at Steam is what stands. Look at it each time.

## Build it

You need Node 22.18 or later (23.6 or later of 23), and pnpm in the version `package.json` names (`corepack enable`
brings it).

```sh
pnpm install
pnpm build:store --api https://api.example.com --site https://example.com
```

`dist/` is the package a store is given, for that API and site. The same source, addresses and locked packages
should give the same bytes. No test here holds that; checking a store's package (below) will show it for each.

`pnpm build` makes a development build in `dist-development/`, for a Floatline that runs on your own
computer.

A build of your own is not meant to connect to Floatline itself. The server answers only the extension ids it knows, to
keep sellers to packages that can be checked against this source. That is no lock: an id can be copied.

Floatline's own development build also has a recorder of what Steam answers it, to test against. That is not here, and a
store build that holds any of it is refused ([`scripts/build.ts`](scripts/build.ts)).

## Check a store package against this source

No version is published yet, so there is nothing to check today. Each one that is will be tagged here, at the commit
it was built from. Then:

1. Install the extension from the store. Open `chrome://version` and note the Profile Path.
2. In that folder, find `Extensions/<the extension's id>/<version>/`.
3. Check out the tag of that version here, run `pnpm install`, then:

```sh
pnpm verify "<that folder>"
```

It says which API and site the package was built for, builds the same here and compares every file byte for
byte. Three things may differ: a store's signatures (`_metadata/`), which are passed over, and the fields it adds to
the manifest and the icons a browser writes anew, which are named. Anything else that differs fails.

## Test it

```sh
pnpm exec playwright install chromium
pnpm test
```

Unit tests, then the built extension in a headless Chromium against stand-ins for Floatline and Steam. No test reaches the
network, unless `FLOATLINE_SCREENSHOTS` names a folder for pictures
([`e2e/screenshots.spec.ts`](e2e/screenshots.spec.ts)): a run with it set loads the fonts.

The browser tests take ports 3391, 3392, 3393 and 3196 of your computer, and do not start while one of them is taken: one
run at a time.

The tests ask for a newer Node than the build, because of jsdom: 22.22.2 or later, 24.15 or later, or 26 and up.

Three kinds of test are not here, because they need Floatline's own repository: the extension against the real API and
its database, the check that the shapes in `src/contract.ts` and the design tokens are exact copies, and the tests of
the recorder.

## Security

Found a problem? [SECURITY.md](SECURITY.md) says how to report it privately.

## License

[MIT](LICENSE), for the code. **The Floatline name and mark are not under it** (`assets/mark.svg`,
`assets/mark-small.svg`, `assets/mark-small-paused.svg`, `assets/app-icon.svg` and the toolbar's icons), and no right to
use them is given. Nor are these parts, made by others:

- Zod, which checks what the extension is sent, is built into the package: MIT.
- Geist Mono, in `assets/fonts/geist-mono/`: SIL Open Font License 1.1, its text beside it.
- The interface icons in `assets/icons/`: the [Solar set](https://icon-sets.iconify.design/solar/) by 480 Design,
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), but for `fl-sell-a.svg`, which is Floatline's own. Their
  files were changed: some attributes were taken out.
- The paisley in the pattern `assets/paisley-tile.svg`: by Aliraeisdanaei, from Wikimedia Commons,
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- The hash in `src/background/steam/hash.ts`: cyrb53 by bryc, in the public domain.

How Steam's requests and answers are shaped was learned from Steam's own pages, public notes on its Web API and other
marketplaces' extensions that are published as source. No code of theirs is here.

Every package carries these notices in `THIRD_PARTY_NOTICES.txt`, which the build writes
([`scripts/notices.ts`](scripts/notices.ts)).

Satoshi and Clash Display, which the popup names, are not in this repository or in the package: their
license does not allow it.

Floatline is not affiliated with Valve. Steam and Counter-Strike are trademarks of Valve Corporation.
