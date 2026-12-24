-- Refresh the selected user's seeded account into a realistic personal finance
-- sandbox. Every row is scoped to the target user. No account balances or
-- transaction amounts are changed; merchant links only add display identity.

do $$
declare
  v_user uuid;
  v_bigbasket uuid;
  v_tata_power uuid;
  v_makemytrip uuid;
  v_amazon uuid;
  v_coursera uuid;
  v_zomato uuid;
  v_netflix uuid;
  v_airtel uuid;
  v_zepto uuid;
  v_flipkart uuid;
  v_swiggy uuid;
  v_spotify uuid;
  v_uber uuid;
  v_goal_travel uuid;
  v_goal_car uuid;
  v_plan_trip uuid;
  v_plan_japan uuid;
  v_plan_home uuid;
  v_plan_car uuid;
  v_commit_rent uuid;
  v_commit_electricity uuid;
  v_commit_internet uuid;
  v_commit_insurance uuid;
  v_commit_goa_hotel uuid;
  v_category_travel uuid;
  v_category_transport uuid;
  v_account_primary uuid;
  v_account_household uuid;
  v_vehicle uuid;
  v_puc_document uuid;
  v_service_record uuid;
begin
  select id into v_user from auth.users
  where lower(email) = lower('santhosh.shanmugavel32@gmail.com');
  if v_user is null or (select count(*) from auth.users where lower(email) = lower('santhosh.shanmugavel32@gmail.com')) <> 1 then
    raise exception 'Expected exactly one target account';
  end if;

  select id into v_bigbasket from merchants where user_id is null and normalized_name = 'bigbasket' limit 1;
  select id into v_tata_power from merchants where user_id is null and normalized_name = 'tata power' limit 1;
  select id into v_makemytrip from merchants where user_id is null and normalized_name = 'makemytrip' limit 1;
  select id into v_amazon from merchants where user_id is null and normalized_name = 'amazon' limit 1;
  select id into v_coursera from merchants where user_id is null and normalized_name = 'coursera' limit 1;
  select id into v_zomato from merchants where user_id is null and normalized_name = 'zomato' limit 1;
  select id into v_netflix from merchants where user_id is null and normalized_name = 'netflix' limit 1;
  select id into v_airtel from merchants where user_id is null and normalized_name = 'airtel' limit 1;
  select id into v_zepto from merchants where user_id is null and normalized_name = 'zepto' limit 1;
  select id into v_flipkart from merchants where user_id is null and normalized_name = 'flipkart' limit 1;
  select id into v_swiggy from merchants where user_id is null and normalized_name = 'swiggy' limit 1;
  select id into v_spotify from merchants where user_id is null and normalized_name = 'spotify' limit 1;
  select id into v_uber from merchants where user_id is null and normalized_name = 'uber' limit 1;
  if v_bigbasket is null or v_tata_power is null or v_makemytrip is null or v_amazon is null
    or v_coursera is null or v_zomato is null or v_netflix is null or v_airtel is null
    or v_zepto is null or v_flipkart is null or v_swiggy is null or v_spotify is null or v_uber is null then
    raise exception 'One or more curated merchant identities are missing';
  end if;

  -- Human-facing account and category names.
  update accounts set name = 'Cash Wallet' where user_id = v_user and name = '[Sample] Cash Wallet';
  update accounts set name = 'Everyday Credit Card' where user_id = v_user and name = '[Sample] Everyday Credit Card';
  update accounts set name = 'Long-term Investments' where user_id = v_user and name = '[Sample] Index Fund';
  update categories set name = 'Food & Dining' where user_id = v_user and name = '[Sample] Food & Dining';
  update categories set name = 'Housing' where user_id = v_user and name = '[Sample] Housing';
  update categories set name = 'Transport' where user_id = v_user and name = '[Sample] Transport';
  update categories set name = 'Bills & Utilities' where user_id = v_user and name = '[Sample] Utilities';
  update categories set name = 'Health' where user_id = v_user and name = '[Sample] Health';
  update categories set name = 'Shopping' where user_id = v_user and name = '[Sample] Shopping';
  update categories set name = 'Education' where user_id = v_user and name = '[Sample] Education';
  update categories set name = 'Subscriptions' where user_id = v_user and name = '[Sample] Subscriptions';
  update categories set name = 'Travel' where user_id = v_user and name = '[Sample] Travel';
  update categories set name = 'Income' where user_id = v_user and name = '[Sample] Income';

  update goals set name = 'Travel fund' where user_id = v_user and name = '[Sample] Goa family getaway';
  update goals set name = 'Emergency fund' where user_id = v_user and name = '[Sample] Emergency cushion';
  update goals set name = 'Car upgrade fund' where user_id = v_user and name = '[Sample] New car fund';
  update goals set name = 'Professional course fund' where user_id = v_user and name = '[Sample] Completed course fund';
  update goals set name = 'Phone upgrade fund' where user_id = v_user and name = '[Sample] Old phone fund';
  update planned_commitments set name = 'Monthly rent', notes = 'Recurring monthly housing payment.' where user_id = v_user and name = '[Sample] Monthly rent';
  update planned_commitments set name = 'Electricity', notes = 'Variable monthly electricity bill.' where user_id = v_user and name = '[Sample] Electricity bill';
  update planned_commitments set name = 'Home internet', notes = 'Monthly broadband payment with a full reserve.' where user_id = v_user and name = '[Sample] Home internet';
  update planned_commitments set name = 'Health insurance', notes = 'Annual premium saved monthly.' where user_id = v_user and name = '[Sample] Annual health insurance';
  update planned_commitments set name = 'Gym membership', notes = 'Paused during a travel-heavy period.' where user_id = v_user and name = '[Sample] Gym membership';
  update planned_commitments set name = 'Laptop installment', notes = 'Twelve-payment purchase plan; now paid off.' where user_id = v_user and name = '[Sample] Laptop installment';
  update planned_commitments set name = 'Spotify Premium', notes = 'Cancelled after reviewing recurring subscriptions.', merchant_identity_id = v_spotify where user_id = v_user and name = '[Sample] Cancelled music service';
  update planned_commitments set merchant_identity_id = v_tata_power where user_id=v_user and name='Electricity';
  update planned_commitments set merchant_identity_id = v_airtel where user_id=v_user and name='Home internet';
  update loans set name = 'Education loan', lender_name = 'State Bank of India', notes = 'Active education loan with a monthly installment.' where user_id = v_user and name = '[Sample] Education loan';
  update loans set name = 'Scooter loan', lender_name = 'HDFC Bank', notes = 'Loan paid in full.' where user_id = v_user and name = '[Sample] Paid-off scooter loan';
  update bill_definitions set merchant_pattern = 'Apartment rent' where user_id = v_user and merchant_pattern = '[Sample] Rent';
  update bill_definitions set merchant_pattern = 'Tata Power' where user_id = v_user and merchant_pattern = '[Sample] Electricity';
  update bill_definitions set merchant_pattern = 'Airtel broadband' where user_id = v_user and merchant_pattern = '[Sample] Internet';
  update bill_definitions set merchant_pattern = 'Netflix' where user_id = v_user and merchant_pattern = '[Sample] Streaming';
  update bill_definitions set merchant_pattern = 'Health insurance' where user_id = v_user and merchant_pattern = '[Sample] Insurance';
  update bill_definitions set merchant_identity_id = v_tata_power where user_id=v_user and merchant_pattern='Tata Power';
  update bill_definitions set merchant_identity_id = v_airtel where user_id=v_user and merchant_pattern='Airtel broadband';
  update bill_definitions set merchant_identity_id = v_netflix where user_id=v_user and merchant_pattern='Netflix';

  update financial_plans set name = 'Goa getaway', description = 'December trip with flights booked and accommodation still due.' where user_id = v_user and name = '[Sample] Goa family getaway';
  update financial_plans set name = 'Home refresh', description = 'A staged home project paused while priorities changed.' where user_id = v_user and name = '[Sample] Home refresh';
  update financial_plans set name = 'Family celebration', description = 'Completed October event with recorded purchases.' where user_id = v_user and name = '[Sample] Family celebration';
  update financial_plans set name = 'Laptop refresh', description = 'Draft list while comparing laptop and accessory options.' where user_id = v_user and name = '[Sample] Laptop upgrade';
  update financial_plans set name = 'Japan spring trip', description = 'Travel moved to a later season; bookings are being reconsidered.' where user_id = v_user and name = '[Sample] Japan spring trip';
  update financial_plans set name = 'Conference trip', description = 'Archived after the event was cancelled.' where user_id = v_user and name = '[Sample] Old conference trip';

  update financial_plan_items set name = 'Goa flights', description = 'Booked through MakeMyTrip.' where user_id = v_user and name = '[Sample] Goa flights';
  update financial_plan_items set name = 'Goa accommodation', description = 'Deposit due before check-in.' where user_id = v_user and name = '[Sample] Goa hotel';
  update financial_plan_items set name = 'Local transport', description = null where user_id = v_user and name = '[Sample] Local activities';
  update financial_plan_items set name = 'Meals and cafes', description = null where user_id = v_user and name = '[Sample] Dining budget';
  update financial_plan_items set name = 'Paint and supplies', description = null where user_id = v_user and name = '[Sample] Paint and supplies';
  update financial_plan_items set name = 'Furniture', description = null where user_id = v_user and name = '[Sample] Furniture';
  update financial_plan_items set name = 'Family dinner', description = null where user_id = v_user and name = '[Sample] Family dinner';
  update financial_plan_items set name = 'Catering', description = null where user_id = v_user and name = '[Sample] Catering';
  update financial_plan_items set name = 'Laptop', description = null where user_id = v_user and name = '[Sample] Laptop';
  update financial_plan_items set name = 'Accessories', description = null where user_id = v_user and name = '[Sample] Accessories';
  update financial_plan_items set name = 'Flights', description = null where user_id = v_user and name = '[Sample] Flights';
  update financial_plan_items set name = 'Hotel', description = 'Reservation cancelled when the trip was postponed.' where user_id = v_user and name = '[Sample] Hotel';
  update financial_plan_items set name = 'Conference pass', description = null where user_id = v_user and name = '[Sample] Conference pass';

  -- Canonical merchant links power the app's merchant names and logo lookup.
  update transactions set merchant = 'Acme Design Studio', item_name = 'Monthly salary', description = 'October salary', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Salary history';
  update transactions set merchant = 'Acme Design Studio', item_name = 'Performance bonus', description = 'Annual performance bonus', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Bonus history';
  update transactions set merchant = 'Property manager', item_name = 'Apartment rent', description = 'November rent', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] November rent';
  update transactions set merchant = 'BigBasket', item_name = 'Weekly groceries', description = 'Grocery order', merchant_identity_id = v_bigbasket
    where user_id = v_user and description = '[Sample] Monthly groceries' and account_id in (select id from accounts where user_id=v_user and type='bank' order by created_at,id offset 0 limit 1);
  update transactions set merchant = 'Tata Power', item_name = 'Electricity bill', description = 'November electricity bill', merchant_identity_id = v_tata_power
    where user_id = v_user and description = '[Sample] November electricity bill';
  update transactions set merchant = 'MakeMyTrip', item_name = 'Weekend trip booking', description = 'Weekend trip booking', merchant_identity_id = v_makemytrip
    where user_id = v_user and description = '[Sample] Weekend travel';
  update transactions set merchant = 'Neighborhood clinic', item_name = 'Health checkup', description = 'Annual health checkup', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Health expense';
  update transactions set merchant = 'Amazon', item_name = 'Household supplies', description = 'Household order', merchant_identity_id = v_amazon
    where user_id = v_user and description = '[Sample] Household purchase';
  update transactions set merchant = null, item_name = 'Travel fund', description = 'Monthly travel savings contribution', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Trip goal contribution';
  update transactions set merchant = null, item_name = 'Emergency fund', description = 'Monthly emergency fund contribution', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Emergency fund contribution';
  update transactions set merchant = 'Independent client', item_name = 'Design project', description = 'Freelance project payment', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Freelance income';
  update transactions set merchant = 'Amazon', item_name = 'Order refund', description = 'Refund for returned item', merchant_identity_id = v_amazon
    where user_id = v_user and description = '[Sample] Purchase refund';
  update transactions set merchant = 'Coursera', item_name = 'Professional course', description = 'Online course fee', merchant_identity_id = v_coursera
    where user_id = v_user and description = '[Sample] Education expense';
  update transactions set merchant = 'Zomato', item_name = 'Dinner order', description = 'Dinner delivery', merchant_identity_id = v_zomato
    where user_id = v_user and description = '[Sample] Dining out';
  update transactions set merchant = 'Netflix', item_name = 'Annual plan', description = 'Streaming subscription', merchant_identity_id = v_netflix
    where user_id = v_user and description = '[Sample] Streaming annual subscription';
  update transactions set merchant = 'MakeMyTrip', item_name = 'Goa flights', description = 'Goa flight booking', merchant_identity_id = v_makemytrip
    where user_id = v_user and description = '[Sample] Booked Goa flights';
  update transactions set merchant = 'Airtel', item_name = 'Home broadband', description = 'Monthly broadband bill', merchant_identity_id = v_airtel
    where user_id = v_user and description = '[Sample] November internet bill';
  update transactions set merchant = 'Zepto', item_name = 'Quick grocery order', description = 'Essentials delivery', merchant_identity_id = v_zepto
    where user_id = v_user and description = '[Sample] Grocery shop';
  update transactions set merchant = 'Independent client', item_name = 'Consulting work', description = 'Consulting project payment', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Additional income';
  update transactions set merchant = 'Flipkart', item_name = 'Laptop installment', description = 'Laptop purchase installment', merchant_identity_id = v_flipkart
    where user_id = v_user and description = '[Sample] Laptop installment payment';
  update transactions set merchant = null, item_name = null, description = 'Transfer to household account', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Transfer to second bank';
  update transactions set merchant = null, item_name = null, description = 'Transfer from primary account', merchant_identity_id = null
    where user_id = v_user and description = '[Sample] Transfer from first bank';
  update transactions set merchant = 'Swiggy', item_name = 'Dinner order', description = 'Dinner delivery', merchant_identity_id = v_swiggy
    where user_id = v_user and description = '[Sample] Card purchase' and item_name = 'Dinner';
  update transactions set merchant = 'Amazon', item_name = 'Headphones', description = 'Headphones order', merchant_identity_id = v_amazon
    where user_id = v_user and description = '[Sample] Card purchase' and item_name = 'Headphones';
  update transactions set merchant = 'Uber', item_name = 'Airport ride', description = 'Ride to the airport', merchant_identity_id = v_uber
    where user_id = v_user and description = '[Sample] Card purchase' and item_name = 'Airport ride';

  -- Add a future Goa accommodation commitment and connect it to the trip Plan.
  select id into v_commit_goa_hotel from planned_commitments where user_id=v_user and name='Goa accommodation deposit' limit 1;
  if v_commit_goa_hotel is null then
    select id into v_category_travel from categories where user_id=v_user and name='Travel';
    select id into v_account_household from accounts where user_id=v_user and type='bank' and deleted_at is null order by created_at,id offset 1 limit 1;
    insert into planned_commitments (user_id,name,category_id,amount_minor,amount_is_estimate,currency,payment_frequency,
      next_payment_date,funding_account_id,payment_account_id,reserve_account_id,tenure_type,status,notes,auto_pay_enabled,auto_protect_enabled,merchant_identity_id)
    values (v_user,'Goa accommodation deposit',v_category_travel,7000000,false,'INR','one_time','2026-12-16',
      v_account_household,v_account_household,v_account_household,'none','active','Hotel deposit for the December getaway.',false,false,v_makemytrip)
    returning id into v_commit_goa_hotel;
    insert into planned_commitment_occurrences (commitment_id,user_id,due_date,amount_minor,reserved_minor,status)
    values (v_commit_goa_hotel,v_user,'2026-12-16',7000000,2000000,'upcoming');
  end if;

  -- Add a car-upgrade Plan directly tied to its savings Goal.
  select id into v_goal_travel from goals where user_id=v_user and name='Travel fund' limit 1;
  select id into v_goal_car from goals where user_id=v_user and name='Car upgrade fund' limit 1;
  select id into v_plan_trip from financial_plans where user_id=v_user and name='Goa getaway' limit 1;
  select id into v_plan_japan from financial_plans where user_id=v_user and name='Japan spring trip' limit 1;
  select id into v_plan_home from financial_plans where user_id=v_user and name='Home refresh' limit 1;
  select id into v_category_travel from categories where user_id=v_user and name='Travel';
  select id into v_category_transport from categories where user_id=v_user and name='Transport';
  select id into v_account_primary from accounts where user_id=v_user and type='bank' and deleted_at is null order by created_at,id offset 0 limit 1;
  select id into v_account_household from accounts where user_id=v_user and type='bank' and deleted_at is null order by created_at,id offset 1 limit 1;

  select id into v_plan_car from financial_plans where user_id=v_user and name='Car upgrade' limit 1;
  if v_plan_car is null then
    insert into financial_plans (user_id,name,description,status,start_date,end_date,base_currency,original_budget_minor,current_budget_minor)
    values (v_user,'Car upgrade','Compare replacement options and build a down payment over time.','draft','2027-07-01','2027-09-30','INR',250000000,250000000)
    returning id into v_plan_car;
    insert into financial_plan_items (plan_id,user_id,name,description,category_id,estimated_amount_minor,estimated_currency,status,expected_date)
    values (v_plan_car,v_user,'Down payment','Target purchase contribution.',v_category_transport,180000000,'INR','planned','2027-08-01');
    insert into financial_plan_items (plan_id,user_id,name,category_id,estimated_amount_minor,estimated_currency,status,expected_date)
    values (v_plan_car,v_user,'Insurance and registration',v_category_transport,22000000,'INR','suggested','2027-08-15');
    insert into financial_plan_items (plan_id,user_id,name,category_id,estimated_amount_minor,estimated_currency,status,expected_date)
    values (v_plan_car,v_user,'Trade-in inspection',v_category_transport,5000000,'INR','suggested','2027-07-20');
    insert into financial_plan_accounts (plan_id,account_id,user_id) values (v_plan_car,v_account_primary,v_user);
  end if;

  delete from financial_plan_goals where user_id=v_user and plan_id in (
    select id from financial_plans where user_id=v_user and name in ('Goa getaway','Home refresh','Family celebration','Laptop refresh','Japan spring trip','Conference trip','Car upgrade')
  );
  insert into financial_plan_goals (plan_id,goal_id,user_id) values
    (v_plan_trip,v_goal_travel,v_user),
    (v_plan_japan,v_goal_travel,v_user),
    (v_plan_car,v_goal_car,v_user);
  delete from financial_plan_commitments where user_id=v_user and plan_id in (
    select id from financial_plans where user_id=v_user and name in ('Goa getaway','Home refresh','Family celebration','Laptop refresh','Japan spring trip','Conference trip','Car upgrade')
  );
  select id into v_commit_rent from planned_commitments where user_id=v_user and name='Monthly rent' limit 1;
  select id into v_commit_electricity from planned_commitments where user_id=v_user and name='Electricity' limit 1;
  select id into v_commit_internet from planned_commitments where user_id=v_user and name='Home internet' limit 1;
  select id into v_commit_insurance from planned_commitments where user_id=v_user and name='Health insurance' limit 1;
  insert into financial_plan_commitments (plan_id,commitment_id,user_id) values
    (v_plan_trip,v_commit_goa_hotel,v_user),
    (v_plan_home,v_commit_rent,v_user);
  update financial_plan_items set commitment_id=v_commit_goa_hotel
    where user_id=v_user and plan_id=v_plan_trip and name='Goa accommodation';

  -- The existing `Goa flights` and `Family dinner` ledger rows stay linked to
  -- their matching Plan Items. Only presentation fields above were changed.

  -- Create a realistic daily-driver vehicle profile and service history.
  select id into v_vehicle from vehicles where user_id=v_user and name='Daily driver' and make='Maruti Suzuki' and model='Baleno' limit 1;
  if v_vehicle is null then
    insert into vehicles (user_id,name,vehicle_type,make,model,variant,manufacturing_year,fuel_type,transmission,
      odometer_unit,fuel_unit,tank_capacity_ml,purchase_date,purchase_amount_minor,purchase_currency,current_odometer,notes,status)
    values (v_user,'Daily driver','car','Maruti Suzuki','Baleno','Zeta',2022,'petrol','manual','km','litre',37000,
      '2022-04-15',75000000,'INR',524300,'Used for weekday commuting and weekend trips.','active')
    returning id into v_vehicle;

    insert into vehicle_fuel_entries (user_id,vehicle_id,occurred_at,odometer,fuel_quantity_ml,total_cost_minor,price_per_unit_minor,currency,fuel_type,is_full_tank,station_name,city)
    values
      (v_user,v_vehicle,'2026-08-21 08:30:00+05:30',482000,29000,350000,12069,'INR','petrol',true,'IndianOil','Bengaluru'),
      (v_user,v_vehicle,'2026-09-02 18:10:00+05:30',488200,30000,366000,12200,'INR','petrol',true,'Bharat Petroleum','Bengaluru'),
      (v_user,v_vehicle,'2026-09-15 07:50:00+05:30',494300,28500,353400,12400,'INR','petrol',true,'IndianOil','Bengaluru'),
      (v_user,v_vehicle,'2026-09-29 19:05:00+05:30',500400,30000,375000,12500,'INR','petrol',true,'Shell','Bengaluru'),
      (v_user,v_vehicle,'2026-10-13 08:15:00+05:30',506500,29000,362500,12500,'INR','petrol',true,'IndianOil','Bengaluru'),
      (v_user,v_vehicle,'2026-10-27 18:40:00+05:30',512600,30000,378000,12600,'INR','petrol',true,'Bharat Petroleum','Bengaluru'),
      (v_user,v_vehicle,'2026-11-10 07:45:00+05:30',518500,28500,359100,12600,'INR','petrol',true,'IndianOil','Bengaluru'),
      (v_user,v_vehicle,'2026-11-24 18:25:00+05:30',524300,29000,365400,12600,'INR','petrol',true,'Shell','Bengaluru');

    insert into vehicle_expenses (user_id,vehicle_id,occurred_at,amount_minor,currency,expense_category,description,vendor,odometer)
    values
      (v_user,v_vehicle,'2026-08-10 12:00:00+05:30',1650000,'INR','insurance','Annual comprehensive policy','HDFC ERGO',478000),
      (v_user,v_vehicle,'2026-10-05 11:30:00+05:30',720000,'INR','service','Scheduled service and oil change','Maruti Suzuki Service',503000),
      (v_user,v_vehicle,'2026-11-11 18:15:00+05:30',85000,'INR','parking','Airport parking and tolls','Airport parking',519000);

    insert into vehicle_maintenance_records (user_id,vehicle_id,title,maintenance_category,serviced_at,odometer,cost_minor,currency,vendor,next_due_date,next_due_odometer,recurrence_months,recurrence_km,status)
    values (v_user,v_vehicle,'Scheduled service','service','2026-10-05 11:30:00+05:30',503000,720000,'INR','Maruti Suzuki Service','2027-04-05',560000,6,5700,'completed')
    returning id into v_service_record;
    insert into vehicle_maintenance_records (user_id,vehicle_id,title,maintenance_category,next_due_date,status,notes)
    values (v_user,v_vehicle,'Next scheduled service','service','2027-04-05','upcoming','Due at six months or 56,000 km, whichever comes first.');

    insert into vehicle_documents (user_id,vehicle_id,document_type,title,issuer,issue_date,expiry_date,status,reminder_days_before)
    values (v_user,v_vehicle,'insurance','Comprehensive motor insurance','HDFC ERGO','2026-08-10','2027-08-09','active',array[30,7,1]);
    insert into vehicle_documents (user_id,vehicle_id,document_type,title,issuer,issue_date,expiry_date,status,reminder_days_before)
    values (v_user,v_vehicle,'puc','Pollution certificate','Authorized PUC centre','2026-11-30','2027-05-29','active',array[30,7,1])
    returning id into v_puc_document;

    insert into vehicle_reminders (user_id,vehicle_id,reminder_type,title,due_date,source_type,source_id)
    values (v_user,v_vehicle,'maintenance_date','Scheduled service due','2027-04-05','maintenance_record',v_service_record);
    insert into vehicle_reminders (user_id,vehicle_id,reminder_type,title,due_date,source_type,source_id)
    values (v_user,v_vehicle,'document_expiry','Pollution certificate renewal','2027-05-29','document',v_puc_document);
  end if;
end;
$$;
