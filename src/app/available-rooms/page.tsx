'use client';

import { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { isOverlap, isRoomAvailable, getRoomAvailability, getRoomAvailabilityText, computeGapInfo } from '../../lib/availability';
import { formatLocalYYYYMMDD } from '../../lib/date';

const pad = (value: number) => String(value).padStart(2, '0');

export default function AvailableRoomsPage() {
    const [rooms, setRooms] = useState<any[]>([]);
    const [contracts, setContracts] = useState<any[]>([]);
    const [waitlists, setWaitlists] = useState<any[]>([]);
    const [intentions, setIntentions] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [showWaitlistModal, setShowWaitlistModal] = useState(false);
    const [showAvailableModal, setShowAvailableModal] = useState(false);

    // Default to current month/year
    const now = new Date();
    const [selectedYear, setSelectedYear] = useState(now.getFullYear());
    const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);

    useEffect(() => {
        fetchData();
    }, []);

    async function fetchData() {
        setLoading(true);
        const [{ data: rData }, { data: cData }, { data: wData }, { data: iData }] = await Promise.all([
            supabase.from('rooms').select('*').order('room_number'),
            supabase.from('contracts').select('*').neq('status', 'cancelled'),
            supabase.from('waitlists').select('*').neq('status', 'จัดสรรห้องแล้ว'),
            supabase.from('renewal_intentions').select('*'),
        ]);

        if (rData) setRooms(rData);
        if (cData) setContracts(cData);
        if (wData) setWaitlists(wData);
        if (iData) setIntentions(iData);
        setLoading(false);
    }

    // เปลี่ยนฟังก์ชันคำนวณวันสิ้นสุด โดยกำหนดเป็นแบบเลข Local Time
    const calculateEndDate = (year: number, month: number) => {
        // เดือนใน Date ของ JS จะเป็น 0-indexed (ม.ค. = 0) ดังนั้นต้อง -1 
        const end = new Date(year + 1, month - 1, 1); // ตั้งต้นเป็นวันที่ 1 ของเดือนเดิมในปีถัดไป
        end.setDate(end.getDate() - 1); // ถอยหลัง 1 วัน จะได้วันสุดท้ายของเดือนก่อนหน้าพอดี
        return formatLocalYYYYMMDD(end);
    };

    // แก้ไขฟังก์ชันแปลงวันที่ไทย เพื่อป้องกันปัญหา Timezone เพี้ยนจาก String ISO
    const formatDateTH = (dateStr: string) => {
        if (!dateStr || dateStr === '2000-01-01' || dateStr === '2099-12-31') return null;
        
        // แยกชิ้นส่วนข้อความ "YYYY-MM-DD" ออกมาสร้างด้วยตัวเลข
        const [y, m, d] = dateStr.split('-').map(Number);
        const localDate = new Date(y, m - 1, d); // ใช้ Local Time ของเครื่องเสมอ
        
        return localDate.toLocaleDateString('th-TH', {
            day: 'numeric', month: 'short', year: '2-digit'
        });
    };

    const formatGap = (from: Date | null, to: Date): string | null => {
        if (!from) return null;
        if (from.getTime() === 0) return null;
        if (from >= to) return null;
        const totalDays = Math.ceil((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
        const months = Math.floor(totalDays / 30);
        const days = totalDays % 30;
        if (months > 0) return `${months} เดือน${days ? ` ${days} วัน` : ''}`;
        return `${totalDays} วัน`;
    };

    const roomsL = rooms.filter(r => r.building === 'L');

    const checkStart = `${selectedYear}-${pad(selectedMonth)}-01`;
    // ส่งเลข ปี และ เดือน เข้าไปคำนวณแทนการส่ง String ISO
    const checkEnd = calculateEndDate(selectedYear, selectedMonth);

    const getLockedRoomsForMonth = (targetStart: string) => {
        const locked = new Set<string>();

        // จับคู่ intention เข้ากับ contract_id
        const byContract: Record<string, any> = {};
        intentions.forEach(i => { if (i.contract_id) byContract[i.contract_id] = i; });

        // 1. หารายการสัญญาล่าสุดของแต่ละห้อง (อิงจากวันที่เริ่ม และเก็บวันที่สิ้นสุดไว้ด้วย)
        const latestContractByRoom: Record<string, any> = {};

        for (const c of contracts) {
            if (c.status === 'cancelled') continue;

            const updateLatest = (roomId: string, role: string, specificStartDate: string | null, specificEndDate: string | null) => {
                if (!roomId) return;
                
                const startDateStr = specificStartDate || c.start_date;
                const startDate = startDateStr ? new Date(startDateStr).getTime() : 0;
                
                if (!latestContractByRoom[roomId] || latestContractByRoom[roomId].startDate < startDate) {
                    latestContractByRoom[roomId] = { 
                        contract: c, 
                        startDate, 
                        role, 
                        endDateStr: specificEndDate 
                    };
                }
            };

            // ส่ง End Date เข้าไปเก็บด้วยเพื่อใช้คำนวณเดือนที่เริ่มว่าง
            updateLatest(c.main_room_id, 'main', c.main_start_date, c.main_end_date);
            updateLatest(c.temp_room_id, 'temp', c.temp_start_date, c.temp_end_date);
            updateLatest(c.move_to_room_id, 'move_to', c.move_start_date, c.move_end_date);
        }

        // 2. กฎล็อกห้องตาม Intention และกฎพิเศษสำหรับห้อง Temp
        const lockedIntents = ['not_asked', 'pending'];

        for (const roomId in latestContractByRoom) {
            const { contract: c, role, endDateStr } = latestContractByRoom[roomId];
            
            // ✅ กฎพิเศษสำหรับห้องชั่วคราว: แสดงห้องว่างแค่เดือนแรก จนกว่าเวลาจริงจะถึงเดือนนั้นถึงจะทบไปเดือนหน้าได้
            if (role === 'temp') {
                if (endDateStr) {
                    const endD = new Date(endDateStr);
                    let vacantY = endD.getFullYear();
                    let vacantM = endD.getMonth() + 1; // เดือนที่หมดสัญญา
                    
                    // ขยับเป็นเดือนถัดไป (หา "เดือนแรก" ที่ห้องจะเริ่มว่าง)
                    vacantM++;
                    if (vacantM > 12) { vacantM = 1; vacantY++; }
                    
                    // แปลงค่าเดือนเป็นตัวเลขเพื่อเปรียบเทียบง่ายขึ้น (เช่น 2026 * 12 + 8)
                    const vacantValue = vacantY * 12 + vacantM;
                    
                    const viewDate = new Date(targetStart);
                    const viewValue = viewDate.getFullYear() * 12 + (viewDate.getMonth() + 1); // เดือนที่กำลังกดดูบนหน้าเว็บ
                    
                    const currD = new Date();
                    const currValue = currD.getFullYear() * 12 + (currD.getMonth() + 1); // เดือนปัจจุบันของเวลาในโลกความเป็นจริง
                    
                    // ถ้ากำลังดู "เดือนในอนาคต" ที่เลยเดือนแรกที่ว่างไปแล้ว (เช่น ดู ก.ย. ทั้งที่ว่างตั้งแต่ ส.ค.)
                    // แต่ "เวลาในโลกจริง" ยังเดินทางไม่ถึงเดือนที่ว่างนั้น (เช่น ตอนนี้เพิ่งเดือน มิ.ย.)
                    // -> ให้ระงับการโชว์ว่าง (ล็อคห้อง) ไว้ก่อน
                    if (viewValue > vacantValue && currValue < vacantValue) {
                        locked.add(roomId);
                    }
                }
                continue; // ข้ามการเช็ค Intention สำหรับห้องชั่วคราว
            }

            // If this contract has a move_to room, and this room is NOT the move_to room,
            // it means the tenant is moving/has moved away from this room.
            // Therefore, the contract's renewal intention (which applies to their stay at the end of the contract)
            // should NOT lock this room.
            if (c.move_to_room_id && c.move_to_room_id !== roomId) {
                continue;
            }

            const intent = byContract[c.id];
            const intentStatus = intent?.intention || 'not_asked'; 
            
            if (lockedIntents.includes(intentStatus)) {
                locked.add(roomId);
            }
        }

        // 3. กฎเดิม: สำหรับสัญญาที่ยังคาบเกี่ยวเข้ามาในเดือนที่ระบบกำลังคำนวณอยู่
        const nonLockIntents = ['not_renew', 'renew_no_room', 'renew'];

        for (const c of contracts) {
            if (c.status === 'cancelled') continue;
            const intent = byContract[c.id];

            const checkOverlapAndLock = (roomId: string, endDateStr: string | null, role: string) => {
                if (!roomId) return;
                
                let endDate = endDateStr;
                if (role !== 'temp' && !endDate) {
                    endDate = c.contract_end_date;
                }
                
                if (endDate && new Date(endDate) >= new Date(targetStart)) {
                    if (role === 'temp') {
                        locked.add(roomId);
                    } else {
                        if (!intent || !nonLockIntents.includes(intent.intention)) {
                            locked.add(roomId);
                        }
                    }
                }
            };

            checkOverlapAndLock(c.main_room_id, c.main_end_date, 'main');
            checkOverlapAndLock(c.temp_room_id, c.temp_end_date, 'temp');
            checkOverlapAndLock(c.move_to_room_id, c.move_end_date, 'move_to');
        }

        // 4. สำหรับข้อมูล Intention ที่ถูกผูกลอยไว้กับห้อง (Room-based) ไม่ได้ผูกกับสัญญา
        for (const intent of intentions) {
            if (intent.room_id) {
                // ข้ามการล็อค หากห้องนี้เป็นห้องชั่วคราวและถูกจัดการด้วยกฎด้านบนไปแล้ว
                if (latestContractByRoom[intent.room_id]?.role === 'temp') continue;

                if (intent.intention === 'not_asked' || intent.intention === 'pending') {
                    locked.add(intent.room_id);
                } else if (!intent.intention || !nonLockIntents.includes(intent.intention)) {
                    if (!locked.has(intent.room_id)) {
                        locked.add(intent.room_id);
                    }
                }
            }
        }

        return locked;
    };

    const lockedRoomIds = useMemo(() => {
        return getLockedRoomsForMonth(checkStart);
    }, [intentions, contracts, checkStart]);

    const overlappingData = useMemo(() => {
        // 1. หาเดือน/ปีที่เก่าที่สุดที่มีคนยังรอคิวอยู่
        let minYear = selectedYear;
        let minMonth = selectedMonth;
        waitlists.forEach(w => {
            if (!w.start_date) return;
            const d = new Date(w.start_date);
            const y = d.getFullYear();
            const m = d.getMonth() + 1;
            if (y < minYear || (y === minYear && m < minMonth)) {
                minYear = y;
                minMonth = m;
            }
        });

        let currY = minYear;
        let currM = minMonth;

        let carriedOverWaitlists: any[] = [];
        
        // ตัวแปรเก็บข้อมูลเฉพาะของเดือนเป้าหมาย (เดือนที่ผู้ใช้เลือกดู)
        let targetMonthStocks: Record<string, any> = {};
        let carriedOverIntoTarget: any[] = [];
        let targetMonthDemand: any[] = [];

        // 2. วนลูปจำลองแจกห้องตั้งแต่อดีต **รวมถึงเดือนปัจจุบัน (<= selectedMonth)**
        while (currY < selectedYear || (currY === selectedYear && currM <= selectedMonth)) {
            const checkStartStr = `${currY}-${pad(currM)}-01`;
            const checkEndStr = calculateEndDate(currY, currM);
            const isTargetMonth = (currY === selectedYear && currM === selectedMonth);

            // เก็บรายชื่อคิวที่ทบจากเดือนที่แล้ว เพื่อนำมาใช้ในเดือนเป้าหมาย
            if (isTargetMonth) {
                carriedOverIntoTarget = [...carriedOverWaitlists];
            }

            const monthLockedRooms = getLockedRoomsForMonth(checkStartStr);
            const monthAvailable = roomsL.filter(r => 
                isRoomAvailable(contracts, intentions, r.id, checkStartStr, checkEndStr) &&
                !monthLockedRooms.has(r.id)
            );

            const monthWaitlists = waitlists.filter(w => {
                if (!w.start_date) return false;
                const d = new Date(w.start_date);
                return d.getFullYear() === currY && (d.getMonth() + 1) === currM;
            });

            // ความต้องการรวมในเดือนนี้
            const currentDemand = [...carriedOverWaitlists, ...monthWaitlists];
            if (isTargetMonth) {
                targetMonthDemand = currentDemand;
            }

            let nextCarryOver: any[] = [];
            let stocksRecord: Record<string, any> = {};

            const roomTypes = ['One Bedroom', 'One Bedroom Exclusive', 'One Bedroom Suite', 'Triple Bedroom'];

            roomTypes.forEach(rt => {
                const demandsOfType = currentDemand.filter(w => w.room_type === rt);
                
                // ✅ จัดเรียงคิว: ให้คนที่ระบุครบ (2) มาก่อน -> ระบุอย่างใดอย่างหนึ่ง (1) -> ไม่ระบุเลย (0)
                const sortedDemands = [...demandsOfType].sort((a, b) => {
                    const aK = (!a.kitchen_type || a.kitchen_type === 'ไม่ระบุ' || a.kitchen_type === '-') ? null : a.kitchen_type;
                    const aV = (!a.view_preference || a.view_preference === 'ไม่ระบุ' || a.view_preference === '-') ? null : a.view_preference;
                    const bK = (!b.kitchen_type || b.kitchen_type === 'ไม่ระบุ' || b.kitchen_type === '-') ? null : b.kitchen_type;
                    const bV = (!b.view_preference || b.view_preference === 'ไม่ระบุ' || b.view_preference === '-') ? null : b.view_preference;

                    const aScore = (aK ? 1 : 0) + (aV ? 1 : 0);
                    const bScore = (bK ? 1 : 0) + (bV ? 1 : 0);

                    return bScore - aScore; // เรียงจากคะแนนมากไปน้อย
                });

                const availableRoomsOfType = monthAvailable.filter(r => r.room_type === rt);
                
                let stock = {
                    frontWest: availableRoomsOfType.filter(r => r.kitchen_type === 'ครัวหน้า' && r.view_direction === 'ทิศตะวันตก').length,
                    frontEast: availableRoomsOfType.filter(r => r.kitchen_type === 'ครัวหน้า' && r.view_direction === 'ทิศตะวันออก').length,
                    backWest: availableRoomsOfType.filter(r => r.kitchen_type === 'ครัวหลัง' && r.view_direction === 'ทิศตะวันตก').length,
                    backEast: availableRoomsOfType.filter(r => r.kitchen_type === 'ครัวหลัง' && r.view_direction === 'ทิศตะวันออก').length,
                    unspecifiedPhysical: availableRoomsOfType.filter(r => !r.kitchen_type && !r.view_direction).length
                };

                let totalNetQuota = availableRoomsOfType.length;
                let unspecifiedWaitlistsCount = 0;

                // เปลี่ยนมาวนลูปจาก sortedDemands ที่จัดเรียงลำดับแล้วแทน
                sortedDemands.forEach(w => {
                    const k = (!w.kitchen_type || w.kitchen_type === 'ไม่ระบุ' || w.kitchen_type === '-') ? null : w.kitchen_type;
                    const v = (!w.view_preference || w.view_preference === 'ไม่ระบุ' || w.view_preference === '-') ? null : w.view_preference;
                    let allocated = false;

                    if (k && v) {
                        if (k === 'ครัวหน้า' && v === 'ทิศตะวันตก' && stock.frontWest > 0) { stock.frontWest--; allocated = true; }
                        else if (k === 'ครัวหน้า' && v === 'ทิศตะวันออก' && stock.frontEast > 0) { stock.frontEast--; allocated = true; }
                        else if (k === 'ครัวหลัง' && v === 'ทิศตะวันตก' && stock.backWest > 0) { stock.backWest--; allocated = true; }
                        else if (k === 'ครัวหลัง' && v === 'ทิศตะวันออก' && stock.backEast > 0) { stock.backEast--; allocated = true; }
                        if (allocated) totalNetQuota--;
                    }
                    else if (k && !v) {
                        if (k === 'ครัวหน้า') {
                            if (stock.frontWest > 0) { stock.frontWest--; allocated = true; }
                            else if (stock.frontEast > 0) { stock.frontEast--; allocated = true; }
                        } else if (k === 'ครัวหลัง') {
                            if (stock.backWest > 0) { stock.backWest--; allocated = true; }
                            else if (stock.backEast > 0) { stock.backEast--; allocated = true; }
                        }
                        if (allocated) totalNetQuota--;
                    }
                    else if (!k && v) {
                        if (v === 'ทิศตะวันตก') {
                            if (stock.frontWest > 0) { stock.frontWest--; allocated = true; }
                            else if (stock.backWest > 0) { stock.backWest--; allocated = true; }
                        } else if (v === 'ทิศตะวันออก') {
                            if (stock.frontEast > 0) { stock.frontEast--; allocated = true; }
                            else if (stock.backEast > 0) { stock.backEast--; allocated = true; }
                        }
                        if (allocated) totalNetQuota--;
                    }
                    else if (!k && !v) {
                        if (totalNetQuota > 0) {
                            totalNetQuota--;
                            allocated = true;
                            unspecifiedWaitlistsCount++;
                            
                            if (stock.unspecifiedPhysical > 0) stock.unspecifiedPhysical--;
                            else if (stock.frontWest > 0) stock.frontWest--;
                            else if (stock.backWest > 0) stock.backWest--;
                            else if (stock.frontEast > 0) stock.frontEast--;
                            else if (stock.backEast > 0) stock.backEast--;
                        }
                    }

                    if (!allocated) {
                        nextCarryOver.push(w);
                    }
                });

                stocksRecord[rt] = {
                    totalNetQuota,
                    frontWest: stock.frontWest,
                    frontEast: stock.frontEast,
                    backWest: stock.backWest,
                    backEast: stock.backEast,
                    unspecifiedWaitlistsCount
                };
            });

            if (isTargetMonth) {
                targetMonthStocks = stocksRecord;
            }

            carriedOverWaitlists = nextCarryOver;

            currM++;
            if (currM > 12) {
                currM = 1;
                currY++;
            }
        }

        return {
            combined: targetMonthDemand,
            carriedOver: carriedOverIntoTarget, // คิวที่ทบจากเดือนก่อนเพื่อมาใช้ในเดือนเป้าหมาย
            stocks: targetMonthStocks // สต๊อกห้องสุทธิของเดือนเป้าหมาย
        };

    }, [waitlists, contracts, intentions, roomsL, lockedRoomIds, selectedYear, selectedMonth]);

    const overlappingWaitlists = overlappingData.combined;
    const carriedOverCount = overlappingData.carriedOver.length;
    const carriedOverIdSet = new Set(overlappingData.carriedOver.map((w: any) => w.id));

    const availableRoomsList = useMemo(() => {
        return roomsL.filter(r => isRoomAvailable(contracts, intentions, r.id, checkStart, checkEnd) && !lockedRoomIds.has(r.id));
    }, [roomsL, contracts, intentions, checkStart, checkEnd, lockedRoomIds]);

    const matrixData = useMemo(() => {
        const rowTypes = [
            { key: 'One Bedroom', display: 'ONE BEDROOM' },
            { key: 'One Bedroom Exclusive', display: 'ONE BED EXCLUSIVE' },
            { key: 'One Bedroom Suite', display: 'ONE BED SUITE' },
            { key: 'Triple Bedroom', display: 'TRIPLE BEDROOM' }
        ];

        const availableRooms = availableRoomsList;

        return rowTypes.map(rt => {
            const rOfTypeTotal = roomsL.filter(r => r.room_type === rt.key);
            const rOfTypeAvail = availableRooms.filter(r => r.room_type === rt.key);
            const wOfType = overlappingWaitlists.filter(w => w.room_type === rt.key);

            // ดึงผลลัพธ์จากระบบจำลองที่หักลบห้องตามกฎมาแล้วเรียบร้อย
            const stockInfo = overlappingData.stocks[rt.key] || {
                totalNetQuota: 0, frontWest: 0, frontEast: 0, backWest: 0, backEast: 0, unspecifiedWaitlistsCount: 0
            };

            const getCellData = (kitchen: string | null, view: string | null, netAfterSimulation: number) => {
                const total = rOfTypeTotal.filter(r => (r.kitchen_type || null) === kitchen && (r.view_direction || null) === view).length;
                const available = rOfTypeAvail.filter(r => (r.kitchen_type || null) === kitchen && (r.view_direction || null) === view).length;
                
                // คำนวณว่าในช่องนี้โดนคิวมาแย่งห้องไปเท่าไหร่ (ห้องว่างตอนแรก - ห้องที่เหลือหลังจำลอง)
                const waitlist = available - netAfterSimulation;
                return { total, available, net: netAfterSimulation, waitlist };
            };

            const totalAvailable = rOfTypeAvail.length;

            return {
                ...rt,
                waitlistCount: wOfType.length,
                totalAvailable,
                netQuota: stockInfo.totalNetQuota, // จะหยุดที่ 0 ตามระบบจำลอง ไม่เกิดเลขติดลบแล้ว
                frontWest: getCellData('ครัวหน้า', 'ทิศตะวันตก', stockInfo.frontWest),
                frontEast: getCellData('ครัวหน้า', 'ทิศตะวันออก', stockInfo.frontEast),
                backWest: getCellData('ครัวหลัง', 'ทิศตะวันตก', stockInfo.backWest),
                backEast: getCellData('ครัวหลัง', 'ทิศตะวันออก', stockInfo.backEast),
                unspecified: {
                    waitlist: stockInfo.unspecifiedWaitlistsCount // นับเฉพาะคิวที่ไม่ระบุและได้ห้องสำเร็จ
                }
            };
        });
    }, [roomsL, availableRoomsList, overlappingWaitlists, overlappingData]);

    const monthsTH = [
        "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
        "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
    ];

    const currentYear = new Date().getFullYear();
    const years = [currentYear, currentYear + 1, currentYear + 2];

    const totalAvailablePhysical = matrixData.reduce((acc, row) => acc + row.totalAvailable, 0);
    const totalWaitlists = matrixData.reduce((acc, row) => acc + row.waitlistCount, 0);
    const newWaitlistsCount = Math.max(0, totalWaitlists - (carriedOverCount || 0));
    const totalNetQuota = matrixData.reduce((acc, row) => acc + row.netQuota, 0);

    return (
        <>
            {/* Import Google Font K2D */}
            <style dangerouslySetInnerHTML={{ __html: `
                @import url('https://fonts.googleapis.com/css2?family=K2D:wght@300;400;500;600;700;800&display=swap');
            ` }} />

            {/* Set Font Family to the main wrapper */}
            <div className="min-h-full flex flex-col bg-transparent" style={{ fontFamily: "'K2D', sans-serif" }}>
                <div className="flex-1 p-8 md:p-10">

                    {/* Date Picker Card */}
                    {/* <div className="bg-white rounded-[2rem] p-6 shadow-sm border border-slate-100 mb-8 max-w-2xl">
                        <h2 className="text-sm font-bold text-slate-700 uppercase tracking-wider mb-4 flex items-center gap-2">
                            <svg className="w-5 h-5 text-[#4F81FF]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path></svg>
                            เลือกรอบบิลเดือนที่ลูกค้าต้องการเข้าพัก
                        </h2>
                        <div className="flex flex-col sm:flex-row gap-4">
                            <div className="flex-1">
                                <label className="block text-xs font-bold text-slate-500 mb-2">เดือน</label>
                                <select
                                    className="w-full bg-slate-50 border border-black rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 outline-none transition-all cursor-pointer font-medium"
                                    value={selectedMonth}
                                    onChange={(e) => setSelectedMonth(Number(e.target.value))}
                                >
                                    {monthsTH.map((m, i) => (
                                        <option key={i} value={i + 1}>{m}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="flex-1">
                                <label className="block text-xs font-bold text-slate-500 mb-2">ปี (ค.ศ.)</label>
                                <select
                                    className="w-full bg-slate-50 border border-black rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 outline-none transition-all cursor-pointer font-medium"
                                    value={selectedYear}
                                    onChange={(e) => setSelectedYear(Number(e.target.value))}
                                >
                                    {years.map((y) => (
                                        <option key={y} value={y}>{y}</option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        <p className="text-xs text-slate-400 mt-4 bg-slate-50 p-3 rounded-lg border border-slate-100 inline-block">
                            <span className="font-semibold text-slate-600">ระยะเวลาคำนวณ 1 ปี:</span> {formatDateTH(checkStart)} - {formatDateTH(checkEnd)}
                        </p>
                    </div> */}

                    {loading ? (
                        <div className="flex justify-center p-20"><div className="animate-spin rounded-full h-10 w-10 border-b-4 border-[#4F81FF]"></div></div>
                    ) : (
                        <>
                            {/* New Redesigned Locked rooms notice */}
                            {lockedRoomIds.size > 0 && (
                                <div className="bg-white rounded-[2rem] p-5 shadow-sm border border-slate-200 mb-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5 relative overflow-hidden">
                                    {/* Accent Line */}
                                    <div className="absolute top-0 left-0 w-2 h-full bg-amber-400"></div>
                                    
                                    <div className="flex items-start sm:items-center gap-4 pl-3">
                                        <div className="w-12 h-12 bg-amber-50 rounded-2xl flex items-center justify-center shrink-0 border border-amber-100 shadow-inner">
                                            <svg className="w-6 h-6 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>
                                            </svg>
                                        </div>
                                        <div>
                                            <h3 className="text-base font-bold text-slate-800 flex flex-wrap items-center gap-2">
                                                ห้องถูกระงับการคำนวณชั่วคราว 
                                                <span className="bg-amber-100 text-amber-700 text-xs px-2.5 py-0.5 rounded-full font-bold">
                                                    {lockedRoomIds.size} ห้อง
                                                </span>
                                            </h3>
                                            <p className="text-sm text-slate-500 mt-0.5">
                                                ระบบยังไม่นำมาคำนวณ เนื่องจากลูกบ้านยังไม่แจ้งความประสงค์ หรือกำลังดำเนินการต่อสัญญา
                                            </p>
                                        </div>
                                    </div>
                                    
                                    <a href="/renewal-check" className="shrink-0 inline-flex items-center gap-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-bold px-6 py-3 rounded-xl transition-all shadow-sm w-full sm:w-auto justify-center group">
                                        จัดการสถานะสัญญา
                                        <svg className="w-4 h-4 text-slate-400 group-hover:text-[#4F81FF] group-hover:translate-x-1 transition-all" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7"></path></svg>
                                    </a>
                                </div>
                            )}

                            {/* KPI Widgets */}
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
                                <button
                                    type="button"
                                    onClick={() => setShowAvailableModal(true)}
                                    className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 flex flex-col relative overflow-hidden text-left hover:bg-slate-50 transition-colors cursor-pointer"
                                    aria-expanded={showAvailableModal}
                                    title="ดูรายการห้องว่างทั้งหมด"
                                >
                                    <div className="absolute top-0 right-0 p-6 opacity-10">
                                        <svg className="w-16 h-16 text-[#4F81FF]" fill="currentColor" viewBox="0 0 20 20"><path d="M4 3a2 2 0 100 4h12a2 2 0 100-4H4z"></path><path fillRule="evenodd" d="M3 8h14v7a2 2 0 01-2 2H5a2 2 0 01-2-2V8zm5 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" clipRule="evenodd"></path></svg>
                                    </div>
                                    <span className="text-sm font-bold text-slate-500 mb-2 relative z-10">ห้องว่างทั้งหมด (Physical)</span>
                                    <div className="relative z-10 flex items-baseline gap-2">
                                        <span className="text-4xl font-black text-[#4F81FF]">{totalAvailablePhysical}</span>
                                        <span className="text-sm font-medium text-slate-400">ห้อง</span>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setShowWaitlistModal(true)}
                                    className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 flex flex-col relative overflow-hidden text-left hover:bg-slate-50 transition-colors cursor-pointer"
                                    aria-expanded={showWaitlistModal}
                                    title="ดูรายละเอียดคิวจองล่วงหน้า"
                                >
                                    <div className="absolute top-0 right-0 p-6 opacity-10">
                                        <svg className="w-16 h-16 text-amber-500" fill="currentColor" viewBox="0 0 20 20"><path d="M9 2a1 1 0 000 2h2a1 1 0 100-2H9z"></path><path fillRule="evenodd" d="M4 5a2 2 0 012-2 3 3 0 003 3h2a3 3 0 003-3 2 2 0 012 2v11a2 2 0 01-2 2H6a2 2 0 01-2-2V5zm3 4a1 1 0 000 2h.01a1 1 0 100-2H7zm3 0a1 1 0 000 2h3a1 1 0 100-2h-3zm-3 4a1 1 0 100 2h.01a1 1 0 100-2H7zm3 0a1 1 0 100 2h3a1 1 0 100-2h-3z" clipRule="evenodd"></path></svg>
                                    </div>
                                    <span className="text-sm font-bold text-slate-500 mb-2 relative z-10">คิวจองล่วงหน้า (Waitlists)</span>
                                    <div className="relative z-10 flex items-baseline gap-3">
                                        <div className="flex items-baseline gap-2">
                                            <span className="text-4xl font-black text-amber-500">{newWaitlistsCount}</span>
                                            <span className="text-sm font-medium text-slate-400">คิว</span>
                                        </div>
                                        {carriedOverCount > 0 && (
                                            <div className="text-sm font-bold text-amber-700 bg-amber-100 px-2 py-1 rounded-xl">
                                                + ทบ {carriedOverCount} คิว
                                            </div>
                                        )}
                                    </div>
                                </button>

                                <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 flex flex-col relative overflow-hidden">
                                    <div className="absolute top-0 right-0 p-6 opacity-10">
                                        <svg className={`w-16 h-16 ${totalNetQuota < 0 ? 'text-red-500' : 'text-emerald-500'}`} fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M12 7a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0V8.414l-4.293 4.293a1 1 0 01-1.414 0L8 10.414l-4.293 4.293a1 1 0 01-1.414-1.414l5-5a1 1 0 011.414 0L11 10.586 14.586 7H12z" clipRule="evenodd"></path></svg>
                                    </div>
                                    <span className="text-sm font-bold text-slate-500 mb-2 relative z-10">คงเหลือสุทธิ (Net Available)</span>
                                    <div className="relative z-10 flex items-baseline gap-2">
                                        <span className={`text-4xl font-black ${totalNetQuota < 0 ? 'text-red-500' : totalNetQuota === 0 ? 'text-slate-500' : 'text-emerald-500'}`}>
                                            {totalNetQuota}
                                        </span>
                                        <span className="text-sm font-medium text-slate-400">ห้อง</span>
                                    </div>
                                </div>
                            </div>

                            {showAvailableModal && (
                                <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
                                    <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[80vh] overflow-auto shadow-2xl">
                                        <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
                                            <h2 className="text-lg font-bold text-gray-900 dark:text-white">รายการห้องว่างทั้งหมด (Physical)</h2>
                                            <button onClick={() => setShowAvailableModal(false)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
                                        </div>

                                        <div className="p-4">
                                            <div className="mb-3 text-sm text-slate-500">รอบบิล: {monthsTH[selectedMonth - 1]} {selectedYear} — แสดง {availableRoomsList.length} ห้อง</div>
                                            <div className="overflow-x-auto">
                                                <table className="min-w-full text-left text-sm text-slate-700 border-collapse">
                                                    <thead className="bg-slate-50 text-slate-500 text-xs uppercase font-bold">
                                                        <tr>
                                                            <th className="p-3 border-b border-slate-200">#</th>
                                                            <th className="p-3 border-b border-slate-200">ห้อง</th>
                                                            <th className="p-3 border-b border-slate-200">ประเภท</th>
                                                            <th className="p-3 border-b border-slate-200">ครัว</th>
                                                            <th className="p-3 border-b border-slate-200">วิว</th>
                                                                <th className="p-3 border-b border-slate-200">อาคาร</th>
                                                                <th className="p-3 border-b border-slate-200">สถานะว่าง</th>
                                                                <th className="p-3 border-b border-slate-200">เมนู</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {availableRoomsList.map((r, idx) => {
                                                            const { availableFrom, availableUntil } = getRoomAvailability(contracts, r.id, checkStart);
                                                            const availText = getRoomAvailabilityText(contracts, r.id, checkStart);
                                                            const gapInfo = computeGapInfo(new Date(checkStart), availableFrom);
                                                            return (
                                                                <tr key={r.id} className="hover:bg-slate-50">
                                                                    <td className="p-3 border-b border-slate-100 align-top">{idx + 1}</td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">
                                                                        <div className="font-bold">ห้อง {r.room_number}</div>
                                                                        <div className="text-xs text-slate-400">ID: {r.id}</div>
                                                                    </td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">{r.room_type || '-'}</td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">{r.kitchen_type || '-'}</td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">{r.view_direction || '-'}</td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">{r.building || '-'}</td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">
                                                                        <div className="text-xs font-semibold text-gray-600">{availText}</div>
                                                                        {gapInfo && (
                                                                            <div className="text-xs mt-1 inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-bold">
                                                                                ต้องอยู่ชั่วคราว {gapInfo.totalDays} วัน (ถึง {gapInfo.untilStr})
                                                                            </div>
                                                                        )}
                                                                    </td>
                                                                    <td className="p-3 border-b border-slate-100 align-top">
                                                                        <a href={`/bookings`} className="text-sm font-bold text-blue-600 hover:underline">ดูรายละเอียด</a>
                                                                    </td>
                                                                </tr>
                                                            );
                                                        })}
                                                        {availableRoomsList.length === 0 && (
                                                            <tr><td colSpan={7} className="p-6 text-center text-slate-400">ไม่มีห้องว่างในรอบนี้</td></tr>
                                                        )}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {showWaitlistModal && (
                                <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
                                    <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[80vh] overflow-auto shadow-2xl">
                                        <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
                                            <h2 className="text-lg font-bold text-gray-900 dark:text-white">รายละเอียดคิวจองล่วงหน้า</h2>
                                            <button onClick={() => setShowWaitlistModal(false)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
                                        </div>

                                        <div className="p-4">
                                            <div className="mb-3 text-sm text-slate-500">
                                                รอบบิล: {monthsTH[selectedMonth - 1]} {selectedYear} — แสดง {overlappingWaitlists.length} คิว
                                                {carriedOverCount > 0 && (
                                                    <span className="ml-2 text-xs inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-bold">
                                                        ทบจากเดือนก่อน {carriedOverCount} คิว
                                                    </span>
                                                )}
                                            </div>
                                            <div className="overflow-x-auto">
                                                <table className="min-w-full text-left text-sm text-slate-700 border-collapse">
                                                    <thead className="bg-slate-50 text-slate-500 text-xs uppercase font-bold">
                                                        <tr>
                                                            <th className="p-3 border-b border-slate-200">#</th>
                                                            <th className="p-3 border-b border-slate-200">ชื่อ</th>
                                                            <th className="p-3 border-b border-slate-200">ประเภทห้อง</th>
                                                            <th className="p-3 border-b border-slate-200">ครัว</th>
                                                            <th className="p-3 border-b border-slate-200">วิว</th>
                                                            <th className="p-3 border-b border-slate-200">วันที่เริ่ม</th>
                                                            <th className="p-3 border-b border-slate-200">วันที่สิ้นสุด</th>
                                                            <th className="p-3 border-b border-slate-200">สถานะ</th>
                                                            <th className="p-3 border-b border-slate-200">เมนู</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {overlappingWaitlists.map((w, idx) => (
                                                            <tr key={w.id} className="hover:bg-slate-50">
                                                                <td className="p-3 border-b border-slate-100 align-top">{idx + 1}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">
                                                                    <div className="font-bold">{w.name || '-'}</div>
                                                                    <div className="text-xs text-slate-400">ID: {w.id}</div>
                                                                    {carriedOverIdSet.has(w.id) && (
                                                                        <div className="text-xs text-amber-600 font-bold mt-1">ทบจากเดือนก่อน</div>
                                                                    )}
                                                                </td>
                                                                <td className="p-3 border-b border-slate-100 align-top">{w.room_type || '-'}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">{w.kitchen_type || '-'}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">{w.view_preference || '-'}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">{formatDateTH(w.start_date) || '-'}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">{formatDateTH(w.end_date) || '-'}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">{w.status || '-'}</td>
                                                                <td className="p-3 border-b border-slate-100 align-top">
                                                                    <a href={`/allocate/${w.id}`} className="text-sm font-bold text-blue-600 hover:underline">จัดสรร</a>
                                                                </td>
                                                            </tr>
                                                        ))}
                                                        {overlappingWaitlists.length === 0 && (
                                                            <tr><td colSpan={9} className="p-6 text-center text-slate-400">ไม่มีคิวที่ตรงกับเงื่อนไขในรอบนี้</td></tr>
                                                        )}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                            {/* Date Picker Card */}
                            <div className="bg-white rounded-[2rem] p-6 shadow-sm border border-slate-100 mb-8 max-w-2xl">
                                <h2 className="text-sm font-bold text-slate-700 uppercase tracking-wider mb-4 flex items-center gap-2">
                                    <svg className="w-5 h-5 text-[#4F81FF]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path></svg>
                                    เลือกรอบบิลเดือนที่ลูกค้าต้องการเข้าพัก
                                </h2>
                                <div className="flex flex-col sm:flex-row gap-4">
                                    <div className="flex-1">
                                        <label className="block text-xs font-bold text-slate-500 mb-2">เดือน</label>
                                        <select
                                            className="w-full bg-slate-50 border border-black rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 outline-none transition-all cursor-pointer font-medium"
                                            value={selectedMonth}
                                            onChange={(e) => setSelectedMonth(Number(e.target.value))}
                                        >
                                            {monthsTH.map((m, i) => (
                                                <option key={i} value={i + 1}>{m}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="flex-1">
                                        <label className="block text-xs font-bold text-slate-500 mb-2">ปี (ค.ศ.)</label>
                                        <select
                                            className="w-full bg-slate-50 border border-black rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 outline-none transition-all cursor-pointer font-medium"
                                            value={selectedYear}
                                            onChange={(e) => setSelectedYear(Number(e.target.value))}
                                        >
                                            {years.map((y) => (
                                                <option key={y} value={y}>{y}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>
                                <p className="text-xs text-slate-400 mt-4 bg-slate-50 p-3 rounded-lg border border-slate-100 inline-block">
                                    <span className="font-semibold text-slate-600">ระยะเวลาคำนวณ 1 ปี:</span> {formatDateTH(checkStart)} - {formatDateTH(checkEnd)}
                                </p>
                            </div>

                            <h2 className="text-lg font-bold text-[#0A2647] mb-4 flex items-center gap-2">
                                <svg className="w-5 h-5 text-[#4F81FF]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
                                สรุปห้องว่าง (หักคิวจองล่วงหน้าแล้ว)
                            </h2>

                            <div className="bg-white dark:bg-slate-900 rounded-[2rem] shadow-lg border border-slate-200 dark:border-slate-800 overflow-hidden mb-10">
                                <div className="overflow-x-auto">
                                    <table className="min-w-full text-left text-sm text-slate-700 dark:text-slate-300 border-collapse border border-slate-200 dark:border-slate-800">
                                        <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 font-bold text-xs uppercase tracking-wider">
                                            <tr>
                                                <th rowSpan={3} className="p-4 bg-gradient-to-br from-slate-100 to-white dark:from-slate-800 dark:to-slate-900 text-slate-800 dark:text-slate-100 font-bold border-r border-slate-200 dark:border-slate-800 text-center align-middle rounded-tl-[1.5rem]">
                                                    TYPE ROOM
                                                </th>
                                                <th rowSpan={3} className="p-4 bg-gradient-to-br from-amber-100 to-white dark:from-amber-950/40 dark:to-slate-900 text-slate-800 dark:text-amber-200 font-bold border-r border-slate-200 dark:border-slate-800 text-center align-middle max-w-[150px]">
                                                    โควต้าจองห้อง<br />(หลังหักจองไม่ระบุห้องแล้ว)
                                                </th>
                                                <th colSpan={2} className="p-3 bg-gradient-to-br from-sky-100 to-white dark:from-sky-950/40 dark:to-slate-900 text-slate-800 dark:text-sky-200 font-bold border-r border-slate-200 dark:border-slate-800 text-center">
                                                    ครัวหน้า
                                                </th>
                                                <th colSpan={2} className="p-3 bg-gradient-to-br from-rose-100 to-white dark:from-rose-950/40 dark:to-slate-900 text-slate-800 dark:text-rose-200 font-bold border-r border-slate-200 dark:border-slate-800 text-center">
                                                    ครัวหลัง
                                                </th>
                                                <th rowSpan={3} className="p-4 bg-gradient-to-br from-purple-100 to-white dark:from-purple-950/40 dark:to-slate-900 text-slate-800 dark:text-purple-200 font-bold text-center align-middle rounded-tr-[1.5rem] border-slate-200 dark:border-slate-800">
                                                    ไม่ระบุ<br />ครัว/ทิศ
                                                </th>
                                            </tr>
                                            <tr>
                                                <th colSpan={2} className="p-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-bold border-r border-slate-200 dark:border-slate-800 text-center">
                                                    View
                                                </th>
                                                <th colSpan={2} className="p-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-bold border-r border-slate-200 dark:border-slate-800 text-center">
                                                    View
                                                </th>
                                            </tr>
                                            <tr>
                                                <th className="p-3 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-[10px] font-bold border-r border-slate-200 dark:border-slate-800 text-center max-w-[160px]">
                                                    คอนโด<br />(ตะวันตก)
                                                </th>
                                                <th className="p-3 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-[10px] font-bold border-r border-slate-200 dark:border-slate-800 text-center max-w-[160px]">
                                                    ซอยตั้งสิน<br />(ตะวันออก)
                                                </th>
                                                <th className="p-3 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-[10px] font-bold border-r border-slate-200 dark:border-slate-800 text-center max-w-[160px]">
                                                    คอนโด<br />(ตะวันตก)
                                                </th>
                                                <th className="p-3 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-[10px] font-bold border-r border-slate-200 dark:border-slate-800 text-center max-w-[160px]">
                                                    ซอยตั้งสิน<br />(ตะวันออก)
                                                </th>
                                            </tr>
                                        </thead>
                                        <tbody className="bg-white dark:bg-slate-950">
                                            {matrixData.map((row) => {
                                                const renderCell = (cell: any) => {
                                                    const isNegative = cell.net < 0;
                                                    const isZero = cell.net === 0;
                                                    const valueClass = isNegative ? 'text-red-500' : isZero ? 'text-slate-400 dark:text-slate-600' : 'text-[#4F81FF] dark:text-blue-400';
                                                    return (
                                                        <td className="p-4 text-center align-top border border-slate-200 dark:border-slate-800">
                                                            <div className={`text-base font-black ${valueClass}`}>
                                                                {cell.net} <span className="text-xs font-normal text-slate-500 dark:text-slate-400">ห้อง</span>
                                                            </div>
                                                            <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-1">
                                                                (ว่าง {cell.available} / ทั้งหมด {cell.total})
                                                            </div>
                                                            {cell.waitlist > 0 && (
                                                                <div className="mt-2 inline-flex items-center justify-center rounded-full bg-amber-100 dark:bg-amber-950/50 px-2 py-1 text-[9px] font-bold text-amber-700 dark:text-amber-300">
                                                                    -{cell.waitlist} waitlist
                                                                </div>
                                                            )}
                                                        </td>
                                                    );
                                                };

                                                return (
                                                    <tr key={row.key} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/50 transition-colors">
                                                        <td className="p-4 font-bold text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 rounded-l-3xl">
                                                            {row.display}
                                                        </td>
                                                        <td className="p-4 border border-slate-200 dark:border-slate-800 text-center bg-slate-50/80 dark:bg-slate-900/80">
                                                            <div className={`text-base font-black ${row.netQuota < 0 ? 'text-red-500' : row.netQuota === 0 ? 'text-slate-400 dark:text-slate-600' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                                                {row.netQuota} <span className="text-xs font-normal text-slate-500 dark:text-slate-400">ห้อง</span>
                                                            </div>
                                                            <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                                                                (ว่าง {row.totalAvailable} / หักจองไม่ระบุห้อง {row.waitlistCount})
                                                            </div>
                                                        </td>
                                                        {renderCell(row.frontWest)}
                                                        {renderCell(row.frontEast)}
                                                        {renderCell(row.backWest)}
                                                        {renderCell(row.backEast)}
                                                        <td className="p-4 text-center align-top border border-slate-200 dark:border-slate-800 rounded-r-3xl bg-slate-50/30 dark:bg-slate-900/10">
                                                            {row.unspecified.waitlist > 0 ? (
                                                                <div className="flex flex-col items-center justify-center h-full">
                                                                    <div className="bg-purple-100 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-900/50 px-3 py-2 rounded-xl w-full">
                                                                        <div className="text-sm font-black text-purple-700 dark:text-purple-300">
                                                                            {row.unspecified.waitlist} <span className="text-xs font-normal text-purple-600 dark:text-purple-400">คิว</span>
                                                                        </div>
                                                                        <div className="text-[10px] text-purple-600 dark:text-purple-400 mt-1 font-bold">
                                                                            รอแอดมินจับคู่ห้องให้
                                                                        </div>
                                                                    </div>
                                                                    <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-2">
                                                                        (นำไปหักลบในยอดแล้ว)
                                                                    </div>
                                                                </div>
                                                            ) : (
                                                                <div className="text-slate-300 dark:text-slate-700 font-medium mt-2">-</div>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </>
    );
}