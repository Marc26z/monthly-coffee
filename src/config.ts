import type { AppConfig } from "./types";

export const CONFIG: AppConfig = {
  recipient: "marc@getalby.com",
  amount: 5,
  currency: "USD",
  message: "Monthly coffee ☕ (funwithfreedomtech.com)",
  zapPlannerBase: "https://zapplanner.albylabs.com",
  relays: [
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://relay.primal.net",
    "wss://relay.nostr.band",
    "wss://purplepag.es",
  ],
  supporterKind: 30078,
  supporterDTag: "monthly-coffee-supporter",
  activeDays: 35,
};
