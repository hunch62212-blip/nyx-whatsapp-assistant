// Run one sync by hand: npm run sync
import { syncHistory, syncWebBrief } from "./history.js";
await syncHistory();
await syncWebBrief();
