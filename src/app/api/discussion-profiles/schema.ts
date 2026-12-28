import { z } from "zod";

const sec = z.number().int().min(0).max(24 * 3600).nullable().optional();
const count = z.number().int().min(0).max(1000).nullable().optional();

/** Pola profilu dyskusji (rozdz. 9); null - bez limitu. */
export const profileFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  firstSec: sec, secondSec: sec, nextSec: sec, adVocemSec: sec,
  adVocemShared: z.boolean().optional(),
  maxRegular: count, maxAdVocem: count,
  personTotalSec: sec, discussionBudgetSec: sec, clubBudgetSec: sec,
  enforcement: z.enum(["WARN", "BLOCK"]).optional(),
  guestsCounted: z.boolean().optional(),
  active: z.boolean().optional(),
});
