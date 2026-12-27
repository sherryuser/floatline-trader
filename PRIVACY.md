# Privacy

What the Floatline Trader extension handles, where it keeps it and who gets it. Floatline's site has its own
privacy page, for your account there.

## What it handles

- **Your Steam sign-in in this browser:** which account it is, its session id and its access token, read from
  two cookies of steamcommunity.com or, if those do not give them or Steam does not take the token in them, from Steam's
  own pages.
- **Your sent offers and your trade history on Steam**, to find the ones that belong to your sales. Read while a
  sale of yours is open, and for up to 14 days after one that ended with the buyer's money back.
- **Your sales, your balance and how many listings you have for sale on Floatline**, for the popup, the toolbar's badge
  and the notifications.
- **On your own Steam inventory page:** each CS2 item's id, to show its float and price beside it. On anyone else's it looks
  only at whose it is.
- **On Steam's API key page:** whether there is a key, to warn you of a scam. Never the key itself; nothing of that page is
  kept or sent.

It does not see your Steam password, your payment details, your chats or any site but Steam and Floatline. It has
no analytics and no advertising.

## Who gets it

- **Floatline** gets what concerns your sales: the offers and trades that belong to them, your SteamID, and a name for
  the browser. When you connect, it gets the SteamID signed in to Steam, whoever's it is, to see that it is yours. After
  that, if somebody else is signed in to Steam, it is told only that.
- **Floatline also gets the access token of your Steam sign-in**, which works for about a day, while it asks for one: while
  you have something for sale or a sale under way, and for an hour after you try to list an item that has no float.
- **Steam** gets the extension's requests, as it gets those of its own pages, and is asked for the pictures in the popup.
- **Google Fonts and Fontshare** are asked for fonts when you open the popup or the welcome page, so they
  see your address on the internet and your browser's name for itself. They are not asked on Steam's pages.

It is used only to send, follow and settle your sales on Floatline. It is never sold, and never used for ads.
Floatline's use of what the extension reads follows the Chrome Web Store User Data Policy, including its Limited Use
requirements.

## What stays in this browser

**Until you disconnect, or Floatline ends the connection:**

- The extension's own token for Floatline, in a database only the extension can open.
- The last state of your open sales, since when your listings are hidden, and until when you paused the sending.
- Marks of the last Steam tokens it dealt with, from which no token can be had back.

**Until you remove the extension:**

- Your settings, whether you made the panel on your Steam inventory small, and what you were told of already.
- What it sent for each sale, to which account, and what came of it, so that nothing is sent twice. What is older than 30 days
  goes the next time something is written here.
- A report that Floatline could not be reached for, until it goes.
- When the connection last changed, and whether Floatline has heard of a disconnect.

**Until the browser closes:**

- The sales being sent and followed, with the buyer's trade link of one to send, and what was last seen of their offers.
- Your SteamID, with what the toolbar's badge is made of.
- Whether Steam is signed in as you, when the extension last reported to Floatline, and how far Steam's clock is from this
  computer's.
- The browser's own number of a tab where you put the key page's warning away.

Your Steam session id and access token are never written down. They are read when they are needed and dropped
after. Removing the extension removes everything it kept.

## What Floatline keeps

- **The access token:** encrypted, and deleted when it ends, about a day after Steam made it. Sooner when you
  disconnect the extension or have nothing left to sell. The server uses it to read your offers and trades and
  changes nothing at Steam.
- **What the extension reports and what the server reads on Steam for your sales:** in each sale's record. Beside the
  sold item, that is what else you offered or gave to its buyer, and when the sold item went to somebody else, never to
  whom. No date is set yet for deleting that record. When one is set, it will be named here.

## Who at Floatline can see it

No page of ours shows your Steam token to anybody, our staff included.

Floatline's staff can open what the extension reports and what we read on Steam for your sales: your offers to the
buyer and trades with them, their times, the items in them and the buyer's Steam account. They do so to settle or help
with a sale, for security, or where the law requires it. You agree to that by connecting the extension: the same words
stand beside the button, and Floatline keeps which wording it was and when.

## Your choices

Disconnect in the popup's settings, or on Floatline under Account › Trading setup. That ends the extension's
token and deletes the Steam token. Without the extension you cannot sell to other players on Floatline; the rest
of Floatline works as before.

Questions about your data: Floatline's support, on the site.
