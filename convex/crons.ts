import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.hourly("delete expired logins", { minuteUTC: 17 }, internal.core.cleanLogins, {});
crons.hourly("delete expired drops", { minuteUTC: 37 }, internal.core.cleanDrops, {});
crons.hourly("delete expired guest passes", { minuteUTC: 47 }, internal.core.cleanGuests, {});
export default crons;
