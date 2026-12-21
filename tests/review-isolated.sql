do $$
declare o uuid:=(select order_id from amuhon_preprint_jobs); i int;
begin
 update amuhon_orders set stripe_payment_id='pi_fixture',stripe_checkout_livemode=false where id=o;
 for i in 1..2 loop perform record_amuhon_payment_review('evt_fixture','pi_fixture','charge.refunded',500,false); end loop;
 assert (select count(*) from amuhon_payment_reviews)=1;
 begin
 update amuhon_orders set printer_submission_status='submitted' where id=o;
 raise exception 'unsafe' using errcode='22000';
 exception when raise_exception then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
 assert (select status from amuhon_orders where id=o)='paid';
 assert (amuhon_order_receipt(o,repeat('a',64))->>'review')::boolean;
 assert amuhon_order_receipt(o,'bad') is null;
end $$;
