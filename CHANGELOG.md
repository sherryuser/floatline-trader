# Changelog

## 1.0.0, not published yet

The first version.

- Connects to Floatline with a pairing code, and only while Steam is signed in as the account you sell from. What
  you agree to by connecting stands beside the code.
- Sends a sale's trade offer from your browser: the sold item alone, to the buyer, asking for nothing.
- Sends one offer at a time, and holds back while an earlier one for the same sale may still be out.
- Follows each sale's offer and trade on Steam, and tells Floatline and you: step by step in the popup, and on the
  toolbar's badge.
- For a sale that is over, cancels any open offer that gives the sold item to that buyer, one made by hand included. One
  that asks for something in return may be left to you. So far tried against a stand-in for Steam only.
- Checks an offer you send by hand on Steam's own page, before it goes.
- Sends Floatline the access token of your Steam sign-in while Floatline asks for one, so that it can see your sales'
  offers and trades.
- Shows float and Floatline price on your own Steam inventory.
