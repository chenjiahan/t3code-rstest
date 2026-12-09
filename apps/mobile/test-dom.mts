import { act } from "react";

// React selects its task scheduler at the first async act boundary. Keep it on native timers
// so awaiting act can finish while a test controls setImmediate and setTimeout.
await act(async () => {});
