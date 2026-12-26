# Rules for opening hours

1. A period belongs to the day on which it starts. `09:00-18:00` includes 09:00. At 18:00 the branch is closed.
2. A period whose end is not later than its start ends on the next day. `16:00-01:00` on a Friday ends on Saturday at 01:00, and
   `08:00-08:00` lasts for 24 hours.
3. An exception replaces the periods that start on its date. A period that started on the day before still ends at its usual time. If
   an exception begins before that, the branch stays open until the later of the two ends.
4. Periods that touch are one. With `09:00-13:00` and `13:00-18:00`, nothing changes at 13:00. This is also true at midnight: after
   `20:00-00:00` on a Friday and `00:00-03:00` on a Saturday, the branch closes at 03:00.
5. The periods of a week must not overlap, neither within a day, nor across midnight, nor from Sunday to Monday. The periods of one
   exception must not overlap either. `loadBranches` refuses such hours with an error that names the branch and both periods.
6. `nextChange` looks 14 days ahead. If nothing changes in that time, it returns null.

All times are the time on the wall clock of the branch. The package knows nothing about time zones.
