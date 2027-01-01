'use strict';
module.exports=(req,res)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');return res.status(423).json({ok:false,error:'ปิดบัญชีประจำปี 2569 แล้ว ตั้งแต่วันที่ 1 มกราคม 2570 กรุณาใช้ https://acc2570.freshywater.in.th/ ระบบเดิมอ่านอย่างเดียว'});};
