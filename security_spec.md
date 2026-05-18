# Security Specification for MCQ QBank

## Data Invariants
- A `Question` must have a non-empty `question` string.
- `options` must be a list of at least 2 strings.
- `correctAnswer` must be an integer within the range of the `options` array.
- `lectureName` must be a non-empty string.
- `createdAt` must be set to the server timestamp.

## The Dirty Dozen (Forbidden Operations)
1. **Unauthenticated Write**: Creating a question without signing in.
2. **Unauthorized Write**: Creating a question as a signed-in user who is not `dejavualaa@gmail.com`.
3. **Invalid Email Write**: Creating a question as `dejavualaa@gmail.com` but without email verification.
4. **State Poisoning**: Injecting extra fields into a question document.
5. **Resource Exhaustion**: Creating a question with an extremely large text body (size limit check).
6. **Reference Poisoning**: Setting an invalid `correctAnswer` index (e.g., -1 or 100).
7. **Identity Spoofing**: Attempting to overwrite an existing question without admin privileges.
8. **Malicious Deletion**: Deleting a question as a non-admin user.
9. **Timestamp Manipulation**: Manually setting `createdAt` to a past or future date instead of the server time.
10. **Lecturer Impersonation**: Modifying a lecture name on a question that is already published.
11. **Shadow Field Injection**: Adding admin-only hidden flags to questions.
12. **Query Scraping**: Attempting to list questions without proper authentication (if we decide to make reading protected, though user said everyone can access to answer). *Correction*: User said "The person who receives the link can access it... they have the right to answer and save". So reading should be public or "signed-in public".

## Role Definitions
- **Admin**: `dejavualaa@gmail.com` (Verified). Full CRUD on `/questions`.
- **User/Guest**: Authenticated or Unauthenticated. Read-only on `/questions`.

## Test Plan
A `firestore.rules.test.ts` will verify that:
- Admin can create/update/delete.
- Guests can read.
- Non-admins are rejected for write operations.
- Data validation helpers reject malformed questions.
