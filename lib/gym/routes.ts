import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  GYM_CONTRACTS,
  gymApplicationDecideContract,
  gymApplicationGetContract,
  gymApplicationsContract,
  gymApplicationSubmitContract,
  gymApplicationWithdrawContract,
  gymAttendanceContract,
  gymBallotContract,
  gymCommitteeCreateContract,
  gymCommitteeEndContract,
  gymCommitteeMemberAddContract,
  gymCommitteeMemberRemoveContract,
  gymCommitteesContract,
  gymCommitteeUpdateContract,
  gymDepositChargeContract,
  gymDepositForfeitContract,
  gymDepositGetContract,
  gymDepositRefundContract,
  gymDepositsFindContract,
  gymPayWaysContract,
  gymDietCreateContract,
  gymDietEndContract,
  gymDietsContract,
  gymDietUpdateContract,
  gymEventCreateContract,
  gymEventGetContract,
  gymEventsContract,
  gymEventStatusContract,
  gymEventUpdateContract,
  gymGroupAddContract,
  gymGroupGetContract,
  gymGroupRemoveContract,
  gymGroupsOfCustomerContract,
  gymGuestCancelContract,
  gymGuestIssueContract,
  gymGuestPayContract,
  gymGuestQuotaContract,
  gymGuestsContract,
  gymMeasureContract,
  gymMeasurementRemoveContract,
  gymMeasurementsContract,
  gymMeetingCreateContract,
  gymMeetingsContract,
  gymMeetingUpdateContract,
  gymMemberCreateContract,
  gymMemberGetContract,
  gymMemberOfCustomerContract,
  gymMembersFindContract,
  gymTrainersContract,
  gymMemberStatusContract,
  gymMemberUpdateContract,
  gymPaperAddContract,
  gymPaperRemoveContract,
  gymPlanChangeApplyContract,
  gymPlanChangeCompleteContract,
  gymPlanChangeQuoteContract,
  gymPlanChangesListContract,
  gymPlanTermsListContract,
  gymPlanTermsSaveContract,
  gymRegisterContract,
  gymRegistrationCancelContract,
  gymRegistrationPayContract,
  gymTransferCreateContract,
  gymTransfersListContract,
  gymVoteCloseContract,
  gymVoteOpenContract,
  gymWorkoutCreateContract,
  gymWorkoutEndContract,
  gymWorkoutsContract,
  gymWorkoutUpdateContract,
} from "@/lib/gym/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { decideApplication, listApplications, readApplication, submitApplication, withdrawApplication } from "@/lib/gym/club/applications";
import { addCommitteeMember, castBallot, closeVote, endCommittee, listCommittees, listMeetings, openVote, removeCommitteeMember, saveCommittee, saveMeeting } from "@/lib/gym/club/committees";
import { cancelRegistration, findEvents, markAttendance, payRegistration, readEvent, registerForEvent, saveEvent, setEventStatus } from "@/lib/gym/club/events";
import { cancelGuestPass, findGuestPasses, guestQuotaOf, issueGuestPass, payGuestPass } from "@/lib/gym/club/guest-passes";
import { dietPlansOf, endDietPlan, saveDietPlan } from "@/lib/gym/fitness/diets";
import { measurementsOf, recordMeasurement, removeMeasurement } from "@/lib/gym/fitness/measurements";
import { endWorkoutPlan, saveWorkoutPlan, workoutPlansOf } from "@/lib/gym/fitness/workouts";
import { addGroupMember, groupsOfCustomer, readGroup, removeGroupMember } from "@/lib/gym/members/member-groups";
import { addMemberPaper, findMembers, listTrainers, memberOfCustomer, readMember, removeMemberPaper, saveMember, setMemberStatus } from "@/lib/gym/members/member-profiles";
import { listPlanTerms, savePlanTerms } from "@/lib/gym/members/plan-terms";
import { listTransfers, transferMembership } from "@/lib/gym/members/transfers";
import { chargeDeposit, depositEvents, depositPayWays, findDeposits, forfeitDeposit, readDeposit, refundDeposit } from "@/lib/gym/money/deposits";
import { applyPlanChange, completePlanChange, listPlanChanges, quotePlanChange } from "@/lib/gym/money/plan-changes";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT G Gym & Club (D-779; packages/contracts/src/routes/gym.ts): member records, plan terms, shared holdings, transfers,
 * deposits and plan changes (`gym.members`); measurements, workout and diet plans (`gym.fitness`); guest passes, events,
 * committees and applications (`gym.club`). The contract gate checks the type-only feature (403 MODULE_DISABLED for another
 * type) and a `gym.*` key; each route calls a core service with the member's viewer. HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;
const CREATED = { status: 201, ...NO_STORE } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

export default defineModule({
  name: "gym",
  contracts: GYM_CONTRACTS,
  register(app) {
    // Member records and papers.
    registerContractRoute(app, gymMembersFindContract, async ({ request, query }) => respond({ members: await findMembers(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymTrainersContract, async ({ request }) => respond({ trainers: await listTrainers(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymMemberCreateContract, async ({ request, body }) => respond(await saveMember(null, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymMemberGetContract, async ({ request, params }) => respond(await readMember(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymMemberUpdateContract, async ({ request, params, body }) => respond(await saveMember(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymMemberStatusContract, async ({ request, params, body }) => respond(await setMemberStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymMemberOfCustomerContract, async ({ request, params }) => respond({ member: await memberOfCustomer(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymPaperAddContract, async ({ request, params, body }) => respond(await addMemberPaper(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymPaperRemoveContract, async ({ request, params }) => respond(await removeMemberPaper(params.id, await viewerOf(request)), NO_STORE));

    // Plan terms, shared holdings, transfers.
    registerContractRoute(app, gymPlanTermsListContract, async ({ request }) => respond({ plans: await listPlanTerms(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymPlanTermsSaveContract, async ({ request, params, body }) => respond(await savePlanTerms(params.planId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymGroupGetContract, async ({ request, params }) => respond(await readGroup(params.membershipId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymGroupsOfCustomerContract, async ({ request, params }) => respond({ groups: await groupsOfCustomer(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymGroupAddContract, async ({ request, params, body }) => respond(await addGroupMember(params.membershipId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymGroupRemoveContract, async ({ request, params }) => respond(await removeGroupMember(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymTransfersListContract, async ({ request, query }) => respond({ transfers: await listTransfers(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymTransferCreateContract, async ({ request, params, body }) => respond(await transferMembership(params.membershipId, body, await viewerOf(request)), NO_STORE));

    // Deposits and plan changes.
    registerContractRoute(app, gymPayWaysContract, async ({ request }) => respond({ payWays: await depositPayWays(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymDepositsFindContract, async ({ request, query }) => respond(await findDeposits(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymDepositChargeContract, async ({ request, body }) => respond(await chargeDeposit(body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymDepositGetContract, async ({ request, params }) => {
      const viewer = await viewerOf(request);
      const deposit = await readDeposit(params.id, viewer);
      return respond({ ...deposit, events: await depositEvents(params.id, viewer) }, NO_STORE);
    });
    registerContractRoute(app, gymDepositRefundContract, async ({ request, params, body }) => respond(await refundDeposit(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymDepositForfeitContract, async ({ request, params, body }) => respond(await forfeitDeposit(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymPlanChangeQuoteContract, async ({ request, params, query }) => respond(await quotePlanChange(params.membershipId, query.toPlanId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymPlanChangeApplyContract, async ({ request, params, body }) => respond(await applyPlanChange(params.membershipId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymPlanChangeCompleteContract, async ({ request, params, body }) => respond(await completePlanChange(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymPlanChangesListContract, async ({ request, query }) => respond({ changes: await listPlanChanges(query, await viewerOf(request)) }, NO_STORE));

    // Fitness.
    registerContractRoute(app, gymMeasurementsContract, async ({ request, params }) => respond(await measurementsOf(params.customerId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymMeasureContract, async ({ request, params, body }) => respond(await recordMeasurement(params.customerId, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymMeasurementRemoveContract, async ({ request, params }) => respond(await removeMeasurement(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymWorkoutsContract, async ({ request, params }) => respond({ plans: await workoutPlansOf(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymWorkoutCreateContract, async ({ request, params, body }) => respond(await saveWorkoutPlan(null, { ...body, customerId: params.customerId }, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymWorkoutUpdateContract, async ({ request, params, body }) => respond(await saveWorkoutPlan(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymWorkoutEndContract, async ({ request, params }) => respond(await endWorkoutPlan(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymDietsContract, async ({ request, params }) => respond({ plans: await dietPlansOf(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymDietCreateContract, async ({ request, params, body }) => respond(await saveDietPlan(null, { ...body, customerId: params.customerId }, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymDietUpdateContract, async ({ request, params, body }) => respond(await saveDietPlan(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymDietEndContract, async ({ request, params }) => respond(await endDietPlan(params.id, await viewerOf(request)), NO_STORE));

    // Guests and events.
    registerContractRoute(app, gymGuestsContract, async ({ request, query }) => respond({ passes: await findGuestPasses(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymGuestQuotaContract, async ({ request, query }) => respond({ quota: await guestQuotaOf(query.hostCustomerId, query.day ?? null, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymGuestIssueContract, async ({ request, body }) => respond(await issueGuestPass(body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymGuestPayContract, async ({ request, params, body }) => respond(await payGuestPass(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymGuestCancelContract, async ({ request, params }) => respond(await cancelGuestPass(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymEventsContract, async ({ request, query }) => respond({ events: await findEvents(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymEventCreateContract, async ({ request, body }) => respond(await saveEvent(null, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymEventGetContract, async ({ request, params }) => respond(await readEvent(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymEventUpdateContract, async ({ request, params, body }) => respond(await saveEvent(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymEventStatusContract, async ({ request, params, body }) => respond(await setEventStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymRegisterContract, async ({ request, params, body }) => respond(await registerForEvent(params.id, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymRegistrationPayContract, async ({ request, params, body }) => respond(await payRegistration(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAttendanceContract, async ({ request, params, body }) => respond(await markAttendance(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymRegistrationCancelContract, async ({ request, params }) => respond(await cancelRegistration(params.id, await viewerOf(request)), NO_STORE));

    // Committee, meetings, votes, applications.
    registerContractRoute(app, gymCommitteesContract, async ({ request }) => respond({ committees: await listCommittees(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymCommitteeCreateContract, async ({ request, body }) => respond(await saveCommittee(null, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymCommitteeUpdateContract, async ({ request, params, body }) => respond(await saveCommittee(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymCommitteeEndContract, async ({ request, params }) => respond(await endCommittee(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymCommitteeMemberAddContract, async ({ request, params, body }) => respond(await addCommitteeMember(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymCommitteeMemberRemoveContract, async ({ request, params }) => respond(await removeCommitteeMember(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymMeetingsContract, async ({ request, params }) => respond({ meetings: await listMeetings(params.id, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymMeetingCreateContract, async ({ request, body }) => respond(await saveMeeting(null, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymMeetingUpdateContract, async ({ request, params, body }) => respond(await saveMeeting(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymVoteOpenContract, async ({ request, params, body }) => respond(await openVote(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymBallotContract, async ({ request, params, body }) => respond(await castBallot(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymVoteCloseContract, async ({ request, params }) => respond(await closeVote(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymApplicationsContract, async ({ request, query }) => respond({ applications: await listApplications(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymApplicationSubmitContract, async ({ request, body }) => respond(await submitApplication(body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymApplicationGetContract, async ({ request, params }) => respond(await readApplication(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymApplicationDecideContract, async ({ request, params, body }) => respond(await decideApplication(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymApplicationWithdrawContract, async ({ request, params }) => respond(await withdrawApplication(params.id, await viewerOf(request)), NO_STORE));
  },
});
