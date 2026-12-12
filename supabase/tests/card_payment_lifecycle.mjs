import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import {
  transfer, deleteTransaction, recordRefund, transitionRefund, reverseRefund,
  upsertCreditCardObligation, reversePaymentAllocation, listCardStatements, allocateCcTransfer,
  proposeCommand, confirmCommand, getUpcomingProjection,
} from "../../packages/domain/application/dist/index.js";

const require = createRequire(new URL("../../packages/domain/infra/package.json", import.meta.url));
const { createClient } = require("@supabase/supabase-js");
const [userId, bankId, cardId, purchaseId, scenario, secondPurchaseId] = process.argv.slice(2);
const enc = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const content = `${enc({alg:"HS256",typ:"JWT"})}.${enc({role:"authenticated",sub:userId,exp:Math.floor(Date.now()/1000)+900})}`;
const token = `${content}.${createHmac("sha256",process.env.REFUND_TEST_SIGNING_KEY).update(content).digest("base64url")}`;
const supabase = createClient("http://127.0.0.1:54361","fixture",{
  global:{headers:{Authorization:`Bearer ${token}`},fetch:async(url,options)=>{
    const response=await fetch(String(url).replace("/rest/v1/","/"),options);
    if(!response.ok) console.error("PostgREST",response.status,await response.clone().text());
    return response;
  }},
  auth:{persistSession:false,autoRefreshToken:false},
});
const ctx={userId,email:"stage24@example.test",supabase,serviceRoleSupabase:supabase};
const must=async result=>{assert.equal(result.ok,true,JSON.stringify(result));return result.value;};
const pay=async(amountMinor,occurredAt)=>{
  const result=await must(await transfer.execute(ctx,{fromAccountId:bankId,toAccountId:cardId,amountMinor,occurredAt}));
  const duplicate=await allocateCcTransfer(ctx,result.toLeg.id);
  assert.equal(duplicate.outcome,"already_allocated","retrying allocation must be idempotent");
  return result;
};
const confirmProposal=async(commandType,payload)=>{
  // This fixture uses a user JWT, so it represents authenticated web/Spensa
  // confirmation. Real service-role MCP confirmation has its own integration test.
  const proposal=await proposeCommand(ctx,"spensa",commandType,payload,{summary:`Confirm ${commandType}`,fields:[]});
  const result=await confirmCommand(ctx,proposal.confirmationId,"spensa");
  assert.equal(result.ok,true,JSON.stringify(result));
  return result.result;
};
const payConfirmed=async(amountMinor,occurredAt)=>{
  await confirmProposal("transfer",{fromAccountId:bankId,toAccountId:cardId,amountMinor,occurredAt});
  const transfers=await rows("transactions","id,occurred_at,deleted_at",[["eq","account_id",cardId],["eq","type","transfer"]]);
  const id=transfers.filter(t=>!t.deleted_at).sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at))[0].id;
  const duplicate=await allocateCcTransfer(ctx,id);
  assert.equal(duplicate.outcome,"already_allocated");
  return id;
};
const rows=async(table,columns,filters=[])=>{
  let q=supabase.from(table).select(columns);
  for(const [method,key,value] of filters)q=q[method](key,value);
  const {data,error}=await q;assert.ifError(error);return data;
};
const snapshot=async obligationId=>{
  const [obligation]=await rows("credit_card_payment_obligations","id,statement_balance_minor,paid_minor,status",[["eq","id",obligationId]]);
  const [account]=await rows("accounts","credit_used_minor,balance_minor",[["eq","id",cardId]]);
  const [bank]=await rows("accounts","balance_minor",[["eq","id",bankId]]);
  const apps=await rows("cc_statement_credit_applications","amount_applied_minor,reversed_at",[["eq","obligation_id",obligationId]]);
  const activeLinks=await rows("credit_card_payment_links","id,amount_applied_minor,reversed_at,pool_id",[["eq","obligation_id",obligationId]]);
  const pools=await rows("cc_advance_pool","id,amount_minor,remaining_minor,status",[["eq","account_id",cardId]]);
  const allCredits=await rows("cc_statement_credits","id,amount_minor,reversed_at,original_transaction_id",[["eq","account_id",cardId]]);
  const allApps=await rows("cc_statement_credit_applications","credit_id,amount_applied_minor,reversed_at");
  const applied=apps.filter(a=>!a.reversed_at).reduce((s,a)=>s+a.amount_applied_minor,0);
  const unapplied=allCredits.filter(c=>!c.reversed_at).reduce((sum,c)=>{
    const used=allApps.filter(a=>a.credit_id===c.id&&!a.reversed_at).reduce((s,a)=>s+a.amount_applied_minor,0);
    return sum+Math.max(0,c.amount_minor-used);
  },0);
  return {gross:obligation.statement_balance_minor,applied,unapplied, cash:obligation.paid_minor,
    remaining:Math.max(0,obligation.statement_balance_minor-applied-obligation.paid_minor),
    status:obligation.status,creditUsed:account.credit_used_minor,bankBalance:bank.balance_minor,activeLinks:activeLinks.filter(x=>!x.reversed_at),
    poolRemaining:pools.filter(p=>p.status==="available").reduce((s,p)=>s+p.remaining_minor,0),pools,
    unappliedCredits:unapplied};
};
const assertTypedStatementProjection=async obligationId=>{
  const statements=await listCardStatements(ctx,cardId);
  const row=statements.find(s=>s.id===obligationId);
  assert.ok(row,"statement detail projection returned the persisted obligation");
  const direct=await snapshot(obligationId);
  assert.deepEqual([row.statementBalanceMinor,row.adjustmentsMinor,row.paidMinor,row.remainingMinor],
    [direct.gross,direct.applied,direct.cash,direct.remaining]);
};
const obligation=scenario==="9"?null:await upsertCreditCardObligation(ctx,{
  accountId:cardId,statementDate:"2026-12-10",periodStart:"2026-11-10",periodEnd:"2026-12-09",
  statementBalanceMinor:1_500_000,dueDate:"2026-12-10",
});
if(obligation) assert.equal(obligation.remainingMinor,1_500_000);

let refundId;
const completeRefund=async(amount=800_000,status="completed",originalTransactionId=purchaseId,occurredAt="2026-12-01")=>{
  const created=await must(await recordRefund.execute(ctx,{
    originalTransactionId,accountId:cardId,eventType:"partial_refund",amountMinor:amount,
    status:"pending",destinationType:"statement_credit",occurredAt,
  }));
  refundId=created.refund.id;
  if(status==="completed") await must(await transitionRefund.execute(ctx,{refundId,newStatus:"completed"}));
};
let paymentAmount=1_500_000;
if(["2","3","4","5","6","7","8","9","10","11","12"].includes(scenario)) {
  if(scenario==="2") { await completeRefund(); paymentAmount=700_000; }
  if(scenario==="3") paymentAmount=400_000;
  if(scenario==="4") paymentAmount=1_500_000;
  if(scenario==="5") { await completeRefund(800_000,"pending"); paymentAmount=1_500_000; }
  if(scenario==="6") {
    const payload={originalTransactionId:purchaseId,accountId:cardId,eventType:"partial_refund",
      amountMinor:800_000,status:"pending",destinationType:"statement_credit",occurredAt:"2026-12-01"};
    const created=await confirmProposal("recordRefund",payload);
    refundId=created.refund_id;
    await confirmProposal("transitionRefund",{refundId,newStatus:"completed"});
    await confirmProposal("reverseRefund",{refundId,note:"test duplicate reversal"});
    await must(await reverseRefund.execute(ctx,{refundId}));
  }
  if(scenario==="7") paymentAmount=400_000;
  if(scenario==="8") paymentAmount=700_000;
  if(scenario==="9") paymentAmount=1_500_000;
  if(scenario==="10") paymentAmount=1_700_000;
  if(scenario==="11") paymentAmount=1_500_000;
  if(scenario==="12") paymentAmount=1_500_000;
  if(scenario==="8") paymentAmount=1_600_000;
}
let secondObligation;
if(scenario==="8") {
  assert.ok(secondPurchaseId,"scenario 8 requires the second statement's source purchase");
  await completeRefund(300_000,"completed",purchaseId,"2026-12-01");
  await completeRefund(200_000,"completed",secondPurchaseId,"2026-12-18");
  secondObligation=await upsertCreditCardObligation(ctx,{
    accountId:cardId,statementDate:"2027-01-10",periodStart:"2026-12-10",periodEnd:"2027-01-09",
    statementBalanceMinor:600_000,dueDate:"2027-01-10",
  });
}
if(scenario==="9") {
  await pay(paymentAmount,"2026-12-02");
  let pools=await rows("cc_advance_pool","id,amount_minor,remaining_minor,status",[["eq","account_id",cardId]]);
  assert.deepEqual(pools.map(p=>[p.amount_minor,p.remaining_minor,p.status]),[[1_500_000,1_500_000,"available"]]);
  let [cardAccount]=await rows("accounts","credit_used_minor",[["eq","id",cardId]]);
  let [bankAccount]=await rows("accounts","balance_minor",[["eq","id",bankId]]);
  assert.deepEqual([cardAccount.credit_used_minor,bankAccount.balance_minor],[0,500_000]);
  const transferId=(await rows("transactions","id,occurred_at,deleted_at",[["eq","account_id",cardId],["eq","type","transfer"]]))
    .filter(x=>!x.deleted_at)[0].id;
  assert.equal((await deleteTransaction.execute(ctx,{transactionId:transferId})).ok,true);
  await reversePaymentAllocation(ctx,transferId);
  pools=await rows("cc_advance_pool","id,amount_minor,remaining_minor,status",[["eq","account_id",cardId]]);
  assert.deepEqual(pools.map(p=>[p.amount_minor,p.remaining_minor,p.status]),[[1_500_000,1_500_000,"reversed"]]);
  [cardAccount]=await rows("accounts","credit_used_minor",[["eq","id",cardId]]);
  [bankAccount]=await rows("accounts","balance_minor",[["eq","id",bankId]]);
  assert.deepEqual([cardAccount.credit_used_minor,bankAccount.balance_minor],[1_500_000,2_000_000]);
  const transferAudit=await rows("cc_transfer_state","transaction_id,status,total_to_links,total_to_pool");
  const auditLog=await rows("audit_log","action,entity_type,entity_id,created_at");
  console.log(JSON.stringify({scenario,poolOnly:true,pools,transferAudit,auditLog,
    balancesAfter:{creditUsed:cardAccount.credit_used_minor,bank:bankAccount.balance_minor},
    advanceBalance:pools.filter(p=>p.status==="available").reduce((s,p)=>s+p.remaining_minor,0)}));
  process.exit(0);
}
if(scenario==="3"||scenario==="7") await pay(paymentAmount,"2026-12-02");
if(scenario==="3") { await completeRefund(); }
if(scenario==="4") { await pay(paymentAmount,"2026-12-02"); await completeRefund(); }
if(scenario==="5") { /* pending receipt is intentionally not payable */ }
if(scenario==="6") { /* refunded then reversed before payment */ }
if(!["3","4","7"].includes(scenario)) {
  if(scenario==="2") await payConfirmed(paymentAmount,"2026-12-02");
  else await pay(paymentAmount,"2026-12-02");
}
let state=await snapshot(obligation.id);
await assertTypedStatementProjection(obligation.id);
if(scenario==="1") assert.equal(state.remaining,0);
if(scenario==="2") assert.deepEqual([state.applied,state.remaining],[800_000,0]);
if(scenario==="3") assert.deepEqual([state.applied,state.cash,state.remaining],[800_000,400_000,300_000]);
if(scenario==="4") assert.deepEqual([state.applied,state.cash,state.remaining],[0,1_500_000,0]);
if(scenario==="5") assert.deepEqual([state.applied,state.cash,state.remaining],[0,1_500_000,0]);
if(scenario==="6") assert.equal(state.remaining,0);
if(scenario==="7") {
  await pay(500_000,"2026-12-03");
  await pay(800_000,"2026-12-04");
  state=await snapshot(obligation.id); assert.equal(state.remaining,0);
}
if(scenario==="3") {
  await pay(300_000,"2026-12-03");
  state=await snapshot(obligation.id); assert.equal(state.remaining,0);
}
let laterObligation;
if(scenario==="10") {
  laterObligation=await upsertCreditCardObligation(ctx,{
    accountId:cardId,statementDate:"2026-12-28",periodStart:"2026-12-01",periodEnd:"2026-12-28",
    statementBalanceMinor:300_000,dueDate:"2027-01-10",
  });
  const laterState=await snapshot(laterObligation.id);
  assert.deepEqual([laterState.cash,laterState.remaining,laterState.poolRemaining],[200_000,100_000,0]);
}
if(scenario==="8") {
  const next=await snapshot(secondObligation.id);
  assert.deepEqual([state.applied,state.cash,state.remaining,next.applied,next.cash,next.remaining],
    [300_000,1_200_000,0,200_000,400_000,0]);
}
if(scenario==="4"||scenario==="11"||scenario==="12") {
  if(scenario==="4") await must(await deleteTransaction.execute(ctx,{transactionId:(await rows("transactions","id",[["eq","account_id",cardId],["eq","type","transfer"]])).at(-1).id}));
}
if(["1","2","3","5","6","7","8","9","10","11"].includes(scenario)) {
  const links=state.activeLinks;
  assert.ok(links.length>0 || state.poolRemaining>0);
  const transferId=(await rows("transactions","id,occurred_at,deleted_at",[["eq","account_id",cardId],["eq","type","transfer"]]))
    .filter(x=>!x.deleted_at).sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at))[0]?.id;
  if(transferId) {
    const reversed=await deleteTransaction.execute(ctx,{transactionId:transferId});
    assert.equal(reversed.ok,true,JSON.stringify(reversed));
    await reversePaymentAllocation(ctx,transferId); // duplicate reversal is idempotent
  }
}
if(scenario==="12") {
  const id=(await rows("transactions","id,occurred_at,deleted_at",[["eq","account_id",cardId],["eq","type","transfer"]]))
    .filter(x=>!x.deleted_at).sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at))[0]?.id;
  const failed=await deleteTransaction.execute(ctx,{transactionId:id});
  assert.equal(failed.ok,false);
  const unchanged=await snapshot(obligation.id);
  assert.deepEqual([unchanged.cash,unchanged.remaining,unchanged.activeLinks.length],[1_500_000,0,1]);
}
const final=await snapshot(obligation.id);
await assertTypedStatementProjection(obligation.id);
const history=await rows("credit_card_payment_links","id,amount_applied_minor,reversed_at,pool_id",[["eq","obligation_id",obligation.id]]);
const refundHistory=await rows("transaction_refunds","id,status,amount_minor,reversed_at,financial_effect_applied",[["eq","original_transaction_id",purchaseId]]);
const audit=await rows("cc_transfer_state","transaction_id,status,total_to_links,total_to_pool");
const auditLog=await rows("audit_log","action,entity_type,entity_id,created_at");
const secondStatementAfter=secondObligation?await snapshot(secondObligation.id):undefined;
const laterStatementAfter=laterObligation?await snapshot(laterObligation.id):undefined;
let upcomingCardPayment;
if(scenario==="2") {
  const upcoming=await getUpcomingProjection(ctx,{startDate:"2026-12-10",endDate:"2027-02-28"});
  upcomingCardPayment=upcoming.events.find(e=>e.kind==="credit_card_payment"&&e.sourceId===cardId);
  assert.equal(upcomingCardPayment?.amountMinor,700_000);
  assert.equal(upcoming.creditCardPaymentDueMinor,700_000);
}
console.log(JSON.stringify({scenario,obligationId:obligation.id,before:state,after:final,upcomingCardPayment,secondStatementAfter,laterStatementAfter,linkHistory:history,refundHistory,transferAudit:audit,auditLog}));
