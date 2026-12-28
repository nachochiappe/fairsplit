-- An occurrence of a recurring expense can be moved to another month. Only the month it
-- was charged for must then stay empty: the months it merely passes through are still
-- due their own charge. Nothing recorded which month that was, so moving an occurrence
-- twice silently lost a charge.
--
-- This is a table and not a column of "Expense" because the API may be deployed before
-- this migration. Prisma names every column in every query, so a missing column would
-- break all expense reads, while a missing table only breaks moving an occurrence.
--
-- Occurrences moved earlier have no row here and count as belonging where they are now.

-- CreateTable
CREATE TABLE "RecurringExpenseMove" (
    "expenseId" TEXT NOT NULL,
    "originalMonth" VARCHAR(7) NOT NULL,

    CONSTRAINT "RecurringExpenseMove_pkey" PRIMARY KEY ("expenseId")
);

-- AddForeignKey
ALTER TABLE "RecurringExpenseMove" ADD CONSTRAINT "RecurringExpenseMove_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- No policies on purpose, as for every other table: only the backend reads this.
ALTER TABLE "RecurringExpenseMove" ENABLE ROW LEVEL SECURITY;
