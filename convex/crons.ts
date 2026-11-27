import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.hourly("delete expired logins", { minuteUTC: 17 }, internal.core.cleanLogins, {});
export default crons;
