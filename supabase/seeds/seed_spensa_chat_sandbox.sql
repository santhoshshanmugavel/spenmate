-- A small, natural Spensa history for the requested single-user sandbox.
-- Messages use the same content shape written by the app. No model provider
-- is called and no confirmation/write actions are created by these chats.

do $$
declare
  v_user uuid;
begin
  select id into v_user from auth.users
   where lower(email)=lower('santhosh.shanmugavel32@gmail.com');
  if v_user is null or (select count(*) from auth.users where lower(email)=lower('santhosh.shanmugavel32@gmail.com')) <> 1 then
    raise exception 'Expected exactly one target account';
  end if;

  insert into ai_conversations (id,user_id,title,created_at,updated_at)
  values
    ('bb000000-0000-4000-8000-000000000001',v_user,'Keeping the Goa trip on budget','2026-12-04T13:15:00Z','2026-12-06T08:12:00Z'),
    ('bb000000-0000-4000-8000-000000000002',v_user,'How Smart Save works','2026-11-29T10:20:00Z','2026-12-04T15:40:00Z'),
    ('bb000000-0000-4000-8000-000000000003',v_user,'Making room for the emergency fund','2026-11-20T12:30:00Z','2026-11-27T14:10:00Z'),
    ('bb000000-0000-4000-8000-000000000004',v_user,'October spending check-in','2026-10-28T09:00:00Z','2026-11-01T16:35:00Z'),
    ('bb000000-0000-4000-8000-000000000005',v_user,'What to do with the completed course goal','2026-10-12T07:40:00Z','2026-10-14T11:25:00Z')
  on conflict (id) do nothing;

  insert into ai_messages (id,conversation_id,role,content,created_at)
  values
    -- Goa trip planning
    ('bb000000-0000-4000-8000-000000000101','bb000000-0000-4000-8000-000000000001','user',jsonb_build_object('kind','text','text','The Goa trip is coming up. What have I already committed to, and what should I keep aside?'),'2026-12-04T13:15:00Z'),
    ('bb000000-0000-4000-8000-000000000102','bb000000-0000-4000-8000-000000000001','assistant',jsonb_build_object('kind','text','text','Your Goa getaway plan is active for 15–20 December with a ₹2,20,000 budget. The accommodation deposit commitment is ₹70,000, and your Travel fund currently shows ₹70,000 saved toward ₹3,00,000. The deposit is a little under a third of the trip budget, so I’d keep the remaining trip costs visible before adding more bookings.'),'2026-12-04T13:15:18Z'),
    ('bb000000-0000-4000-8000-000000000103','bb000000-0000-4000-8000-000000000001','user',jsonb_build_object('kind','text','text','Flights are already booked. Is the hotel deposit the main thing still due?'),'2026-12-06T08:10:00Z'),
    ('bb000000-0000-4000-8000-000000000104','bb000000-0000-4000-8000-000000000001','assistant',jsonb_build_object('kind','text','text','Yes. In your current records, the Goa accommodation deposit is the trip-linked commitment still marked active. Your flights are already in the plan as booked. I’d leave room for local transport and meals too, since those are part of the plan even though they aren’t separate fixed bills.'),'2026-12-06T08:12:00Z'),

    -- Smart Save explainer
    ('bb000000-0000-4000-8000-000000000201','bb000000-0000-4000-8000-000000000002','user',jsonb_build_object('kind','text','text','I see Smart Save activity after some purchases. Did it actually take money out of my account?'),'2026-11-29T10:20:00Z'),
    ('bb000000-0000-4000-8000-000000000202','bb000000-0000-4000-8000-000000000002','assistant',jsonb_build_object('kind','text','text','No. Smart Save records a virtual reservation against eligible spending; it does not create a transfer or change your bank balance. Your current INR activity shows ₹3,164.55 reserved across those captures. You can review the activity before deciding what to do with the reserved amount.'),'2026-11-29T10:20:20Z'),
    ('bb000000-0000-4000-8000-000000000203','bb000000-0000-4000-8000-000000000002','user',jsonb_build_object('kind','text','text','Does it save on rent and every small coffee too?'),'2026-12-04T15:39:00Z'),
    ('bb000000-0000-4000-8000-000000000204','bb000000-0000-4000-8000-000000000002','assistant',jsonb_build_object('kind','text','text','It only considers eligible posted expenses from the bank account you selected for Smart Save. Very small transactions can fall below the configured threshold, and transfers, income, and goal contributions aren’t spending captures. You can change the account selection or rules in Smart Save settings.'),'2026-12-04T15:40:00Z'),

    -- Goals
    ('bb000000-0000-4000-8000-000000000301','bb000000-0000-4000-8000-000000000003','user',jsonb_build_object('kind','text','text','I’m saving for a car and still need to build my emergency fund. How should I think about the two?'),'2026-11-20T12:30:00Z'),
    ('bb000000-0000-4000-8000-000000000302','bb000000-0000-4000-8000-000000000003','assistant',jsonb_build_object('kind','text','text','Your Emergency fund is at ₹2,90,000 of ₹10,00,000, while the Car upgrade fund is just getting started toward ₹18,00,000. You could keep a steady contribution going to both, with a larger share for whichever goal matters most right now. The right split depends on your monthly essentials and how much flexibility you want.'),'2026-11-20T12:30:22Z'),
    ('bb000000-0000-4000-8000-000000000303','bb000000-0000-4000-8000-000000000003','user',jsonb_build_object('kind','text','text','I don’t want to stop the car goal completely. Can I revisit the split after the Goa trip?'),'2026-11-27T14:08:00Z'),
    ('bb000000-0000-4000-8000-000000000304','bb000000-0000-4000-8000-000000000003','assistant',jsonb_build_object('kind','text','text','That’s reasonable. The Goa plan ends on 20 December, so you could review your actual trip spend afterward and set the split using what remains in your monthly budget. Your goals can keep their current targets while you decide the contribution amounts.'),'2026-11-27T14:10:00Z'),

    -- Spending review
    ('bb000000-0000-4000-8000-000000000401','bb000000-0000-4000-8000-000000000004','user',jsonb_build_object('kind','text','text','Can you give me a quick October check-in? I had a few bigger purchases.'),'2026-10-28T09:00:00Z'),
    ('bb000000-0000-4000-8000-000000000402','bb000000-0000-4000-8000-000000000004','assistant',jsonb_build_object('kind','text','text','The feed shows rent, groceries, an electricity bill, a Netflix renewal, and work-from-home accessories in October. The home-office purchase is a one-off; rent, utilities, and streaming are the recurring items to plan around. If you want, we can look at those recurring costs separately.'),'2026-10-28T09:00:15Z'),
    ('bb000000-0000-4000-8000-000000000403','bb000000-0000-4000-8000-000000000004','user',jsonb_build_object('kind','text','text','I’m thinking of cancelling one subscription before the next renewal.'),'2026-11-01T16:33:00Z'),
    ('bb000000-0000-4000-8000-000000000404','bb000000-0000-4000-8000-000000000004','assistant',jsonb_build_object('kind','text','text','Netflix is the recurring streaming charge shown in this feed at ₹649. If you still use it, keeping it may be worthwhile; otherwise, cancelling before renewal is a simple place to trim a recurring expense. Your Spotify Premium commitment is already marked cancelled.'),'2026-11-01T16:35:00Z'),

    -- Completed goal
    ('bb000000-0000-4000-8000-000000000501','bb000000-0000-4000-8000-000000000005','user',jsonb_build_object('kind','text','text','My professional course fund is marked complete. Should I move that monthly saving somewhere else?'),'2026-10-12T07:40:00Z'),
    ('bb000000-0000-4000-8000-000000000502','bb000000-0000-4000-8000-000000000005','assistant',jsonb_build_object('kind','text','text','The Professional course fund shows its ₹60,000 target completed. You could redirect future contributions to the Emergency fund or Travel fund, depending on which is the higher priority. The completed goal itself stays as a record of what you saved.'),'2026-10-12T07:40:14Z'),
    ('bb000000-0000-4000-8000-000000000503','bb000000-0000-4000-8000-000000000005','user',jsonb_build_object('kind','text','text','Emergency fund first for now.'),'2026-10-14T11:24:00Z'),
    ('bb000000-0000-4000-8000-000000000504','bb000000-0000-4000-8000-000000000005','assistant',jsonb_build_object('kind','text','text','That fits the longer-term cushion you’re building. Your Emergency fund is active, and you can adjust the monthly amount any time without changing the goal target.'),'2026-10-14T11:25:00Z')
  on conflict (id) do nothing;

  update ai_conversations c
     set updated_at = greatest(c.updated_at, v.latest_message)
    from (values
      ('bb000000-0000-4000-8000-000000000001'::uuid,'2026-12-06T08:12:00Z'::timestamptz),
      ('bb000000-0000-4000-8000-000000000002'::uuid,'2026-12-04T15:40:00Z'::timestamptz),
      ('bb000000-0000-4000-8000-000000000003'::uuid,'2026-11-27T14:10:00Z'::timestamptz),
      ('bb000000-0000-4000-8000-000000000004'::uuid,'2026-11-01T16:35:00Z'::timestamptz),
      ('bb000000-0000-4000-8000-000000000005'::uuid,'2026-10-14T11:25:00Z'::timestamptz)
    ) as v(conversation_id,latest_message)
   where c.id=v.conversation_id and c.user_id=v_user;
end;
$$;
