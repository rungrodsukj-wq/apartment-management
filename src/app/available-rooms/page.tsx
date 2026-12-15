'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { supabase } from '../../lib/supabase';
import { isOverlap, isRoomAvailable, getRoomAvailability, getRoomAvailabilityText, computeGapInfo } from '../../lib/availability';

const pad = (value: number) => String(value).padStart(2, '0');

export default function AvailableRoomsPage() {
    const [rooms, setRooms] = useState<any[]>([]);
    const [contracts, setContracts] = useState<any[]>([]);
    const [waitlists, setWaitlists] = useState<any[]>([]);
    const [intentions, setIntentions] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [showWaitlistModal, setShowWaitlistModal] = useState(false);
    const [showAvailableModal, setShowAvailableModal] = useState(false);
    const [viewMode, setViewMode] = useState<'1m' | '3m'>('3m');
    const [activeModal, setActiveModal] = useState<{ type: 'available' | 'waitlist'; year: number; month: number } | null>(null);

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
        return end.toISOString().split('T')[0];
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

    const targetMonths = useMemo(() => {
        const count = viewMode === '3m' ? 3 : 1;
        const list: { year: number; month: number; key: string; checkStart: string; checkEnd: string }[] = [];
        let y = selectedYear;
        let m = selectedMonth;
        for (let i = 0; i < count; i++) {
            list.push({
                year: y,
                month: m,
                key: `${y}-${pad(m)}`,
                checkStart: `${y}-${pad(m)}-01`,
                checkEnd: calculateEndDate(y, m),
            });
            m++;
            if (m > 12) {
                m = 1;
                y++;
            }
        }
        return list;
    }, [selectedYear, selectedMonth, viewMode]);

    const getLockedRoomIdsForStart = (monthStartStr: string) => {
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
                    
                    const viewDate = new Date(monthStartStr);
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
                
                if (endDate && new Date(endDate) >= new Date(monthStartStr)) {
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
        return getLockedRoomIdsForStart(checkStart);
    }, [intentions, contracts, checkStart]);

    const buildMatrixForMonth = (availableRooms: any[], overlappingWaitlists: any[], stocksByType: Record<string, any>) => {
        const rowTypes = [
            { key: 'One Bedroom', display: 'ONE BEDROOM' },
            { key: 'One Bedroom Exclusive', display: 'ONE BED EXCLUSIVE' },
            { key: 'One Bedroom Suite', display: 'ONE BED SUITE' },
            { key: 'Triple Bedroom', display: 'TRIPLE BEDROOM' }
        ];

        return rowTypes.map(rt => {
            const rOfTypeTotal = roomsL.filter(r => r.room_type === rt.key);
            const rOfTypeAvail = availableRooms.filter(r => r.room_type === rt.key);
            const wOfType = overlappingWaitlists.filter(w => w.room_type === rt.key);

            const stockInfo = stocksByType[rt.key] || {
                totalNetQuota: 0, frontWest: 0, frontEast: 0, backWest: 0, backEast: 0, unspecifiedWaitlistsCount: 0
            };

            const getCellData = (kitchen: string | null, view: string | null, netAfterSimulation: number) => {
                const total = rOfTypeTotal.filter(r => (r.kitchen_type || null) === kitchen && (r.view_direction || null) === view).length;
                const available = rOfTypeAvail.filter(r => (r.kitchen_type || null) === kitchen && (r.view_direction || null) === view).length;
                const waitlist = available - netAfterSimulation;
                return { total, available, net: netAfterSimulation, waitlist };
            };

            const totalAvailable = rOfTypeAvail.length;

            return {
                ...rt,
                waitlistCount: wOfType.length,
                totalAvailable,
                netQuota: stockInfo.totalNetQuota,
                frontWest: getCellData('ครัวหน้า', 'ทิศตะวันตก', stockInfo.frontWest),
                frontEast: getCellData('ครัวหน้า', 'ทิศตะวันออก', stockInfo.frontEast),
                backWest: getCellData('ครัวหลัง', 'ทิศตะวันตก', stockInfo.backWest),
                backEast: getCellData('ครัวหลัง', 'ทิศตะวันออก', stockInfo.backEast),
                unspecified: {
                    waitlist: stockInfo.unspecifiedWaitlistsCount
                }
            };
        });
    };

    const monthsSimulation = useMemo(() => {
        const lastTarget = targetMonths[targetMonths.length - 1];
        const targetKeySet = new Set(targetMonths.map(t => t.key));

        // 1. หาเดือน/ปีที่เก่าที่สุดที่มีคนยังรอคิวอยู่
        let minYear = targetMonths[0].year;
        let minMonth = targetMonths[0].month;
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
        const snapshotsByKey: Record<string, any> = {};

        // 2. วนลูปจำลองแจกห้องตั้งแต่อดีตจนถึงเดือนเป้าหมายสุดท้าย (เดือนที่ 1 หรือ เดือนที่ 3)
        while (currY < lastTarget.year || (currY === lastTarget.year && currM <= lastTarget.month)) {
            const monthKey = `${currY}-${pad(currM)}`;
            const checkStartStr = `${currY}-${pad(currM)}-01`;
            const checkEndStr = calculateEndDate(currY, currM);
            const isTargetMonth = targetKeySet.has(monthKey);

            const carriedOverForThisMonth = isTargetMonth ? [...carriedOverWaitlists] : [];

            const monthLockedIds = getLockedRoomIdsForStart(checkStartStr);
            const monthAvailable = roomsL.filter(r => 
                isRoomAvailable(contracts, intentions, r.id, checkStartStr, checkEndStr) &&
                !monthLockedIds.has(r.id)
            );

            const monthWaitlists = waitlists.filter(w => {
                if (!w.start_date) return false;
                const d = new Date(w.start_date);
                return d.getFullYear() === currY && (d.getMonth() + 1) === currM;
            });

            // ความต้องการรวมในเดือนนี้
            const currentDemand = [...carriedOverWaitlists, ...monthWaitlists];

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

                    return bScore - aScore;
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
                const matrix = buildMatrixForMonth(monthAvailable, currentDemand, stocksRecord);
                const carriedOverCount = carriedOverForThisMonth.length;
                const totalAvailablePhysical = matrix.reduce((acc, row) => acc + row.totalAvailable, 0);
                const totalWaitlists = matrix.reduce((acc, row) => acc + row.waitlistCount, 0);
                const newWaitlistsCount = Math.max(0, totalWaitlists - carriedOverCount);
                const totalNetQuota = matrix.reduce((acc, row) => acc + row.netQuota, 0);

                snapshotsByKey[monthKey] = {
                    key: monthKey,
                    year: currY,
                    month: currM,
                    checkStart: checkStartStr,
                    checkEnd: checkEndStr,
                    availableRoomsList: monthAvailable,
                    combined: currentDemand,
                    carriedOver: carriedOverForThisMonth,
                    carriedOverCount,
                    carriedOverIdSet: new Set(carriedOverForThisMonth.map((w: any) => w.id)),
                    stocks: stocksRecord,
                    matrixData: matrix,
                    totalAvailablePhysical,
                    totalWaitlists,
                    newWaitlistsCount,
                    totalNetQuota,
                };
            }

            carriedOverWaitlists = nextCarryOver;

            currM++;
            if (currM > 12) {
                currM = 1;
                currY++;
            }
        }

        return targetMonths.map(t => snapshotsByKey[t.key]).filter(Boolean);
    }, [waitlists, contracts, intentions, roomsL, targetMonths]);

    const primaryMonthData = monthsSimulation[0];
    const overlappingWaitlists = primaryMonthData?.combined || [];
    const carriedOverCount = primaryMonthData?.carriedOverCount || 0;
    const carriedOverIdSet = primaryMonthData?.carriedOverIdSet || new Set();
    const availableRoomsList = primaryMonthData?.availableRoomsList || [];
    const matrixData = primaryMonthData?.matrixData || [];

    const monthsTH = [
        "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
        "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
    ];

    const currentYear = new Date().getFullYear();
    const years = [currentYear, currentYear + 1, currentYear + 2];

    const totalAvailablePhysical = primaryMonthData?.totalAvailablePhysical || 0;
    const totalWaitlists = primaryMonthData?.totalWaitlists || 0;
    const newWaitlistsCount = primaryMonthData?.newWaitlistsCount || 0;
    const totalNetQuota = primaryMonthData?.totalNetQuota || 0;

    const shiftMonth = (delta: number) => {
        const d = new Date(selectedYear, selectedMonth - 1 + delta, 1);
        setSelectedYear(d.getFullYear());
        setSelectedMonth(d.getMonth() + 1);
    };

    const modalMonthData = useMemo(() => {
        if (!activeModal) return null;
        return monthsSimulation.find(m => m.year === activeModal.year && m.month === activeModal.month) || null;
    }, [activeModal, monthsSimulation]);

    return (
        <div className="min-h-full flex flex-col">
            <div className="flex-1 p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
                {loading ? (
                    <div className="min-h-[40vh] flex items-center justify-center">
                        <div className="w-8 h-8 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
                    </div>
                ) : (
                    <>
                        {/* Locked rooms notice */}
                        {lockedRoomIds.size > 0 && (
                            <div className="bg-white rounded-2xl p-5 border border-slate-200/80 border-l-4 border-l-amber-500 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                                <div className="flex items-start sm:items-center gap-3.5">
                                    <div className="w-10 h-10 bg-amber-50 border border-amber-200/70 rounded-xl flex items-center justify-center shrink-0 text-amber-600">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z" />
                                        </svg>
                                    </div>
                                    <div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h3 className="text-sm font-semibold text-slate-800">
                                                ห้องถูกระงับการคำนวณชั่วคราว
                                            </h3>
                                            <span className="bg-amber-50 text-amber-700 border border-amber-200/70 text-xs px-2 py-0.5 rounded-md font-medium tabular-nums">
                                                {lockedRoomIds.size} ห้อง
                                            </span>
                                        </div>
                                        <p className="text-xs text-slate-500 mt-1">
                                            ระบบยังไม่นำมาคำนวณ เนื่องจากลูกบ้านยังไม่แจ้งความประสงค์ หรือกำลังดำเนินการต่อสัญญา
                                        </p>
                                    </div>
                                </div>

                                <Link
                                    href="/renewal-check"
                                    className="shrink-0 inline-flex items-center justify-center gap-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-medium px-4 py-2 rounded-lg transition-colors duration-150 w-full sm:w-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                                >
                                    จัดการสถานะสัญญา
                                    <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                                    </svg>
                                </Link>
                            </div>
                        )}

                        {/* KPI Widgets */}
                        {viewMode === '1m' ? (
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <button
                                    type="button"
                                    onClick={() => setActiveModal({ type: 'available', year: selectedYear, month: selectedMonth })}
                                    className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex flex-col text-left hover:bg-slate-50/70 hover:border-slate-300/80 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                                    aria-expanded={activeModal?.type === 'available'}
                                    title="ดูรายการห้องว่างทั้งหมด"
                                >
                                    <div className="flex items-center justify-between w-full mb-2">
                                        <span className="text-xs font-medium text-slate-500">ห้องว่างทั้งหมด (Physical)</span>
                                        <span className="text-xs text-slate-400">ดูรายการ</span>
                                    </div>
                                    <div className="flex items-baseline gap-2">
                                        <span className="text-3xl font-semibold text-[#0A2647] tabular-nums">{totalAvailablePhysical}</span>
                                        <span className="text-sm text-slate-400">ห้อง</span>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setActiveModal({ type: 'waitlist', year: selectedYear, month: selectedMonth })}
                                    className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex flex-col text-left hover:bg-slate-50/70 hover:border-slate-300/80 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                                    aria-expanded={activeModal?.type === 'waitlist'}
                                    title="ดูรายละเอียดคิวจองล่วงหน้า"
                                >
                                    <div className="flex items-center justify-between w-full mb-2">
                                        <span className="text-xs font-medium text-slate-500">คิวจองล่วงหน้า (Waitlists)</span>
                                        <span className="text-xs text-slate-400">ดูรายการ</span>
                                    </div>
                                    <div className="flex items-baseline gap-2.5 flex-wrap">
                                        <div className="flex items-baseline gap-2">
                                            <span className="text-3xl font-semibold text-amber-600 tabular-nums">{newWaitlistsCount}</span>
                                            <span className="text-sm text-slate-400">คิว</span>
                                        </div>
                                        {carriedOverCount > 0 && (
                                            <span className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200/70 px-2 py-0.5 rounded-md tabular-nums">
                                                + ทบ {carriedOverCount} คิว
                                            </span>
                                        )}
                                    </div>
                                </button>

                                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex flex-col">
                                    <span className="text-xs font-medium text-slate-500 mb-2">คงเหลือสุทธิ (Net Available)</span>
                                    <div className="flex items-baseline gap-2">
                                        <span
                                            className={`text-3xl font-semibold tabular-nums ${
                                                totalNetQuota < 0
                                                    ? 'text-red-600'
                                                    : totalNetQuota === 0
                                                    ? 'text-slate-500'
                                                    : 'text-emerald-600'
                                            }`}
                                        >
                                            {totalNetQuota}
                                        </span>
                                        <span className="text-sm text-slate-400">ห้อง</span>
                                    </div>
                                </div>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                {monthsSimulation.map((mData, idx) => (
                                    <div key={mData.key} className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex flex-col gap-3">
                                        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                                            <div>
                                                <span className="text-xs font-medium text-slate-400">เดือนที่ {idx + 1}</span>
                                                <h3 className="text-base font-semibold text-[#0A2647]">
                                                    {monthsTH[mData.month - 1]} {mData.year}
                                                </h3>
                                            </div>
                                            <a
                                                href={`#month-${mData.key}`}
                                                className="text-xs font-medium text-[#0A2647] bg-slate-100 hover:bg-slate-200/70 px-2.5 py-1 rounded-md transition-colors"
                                            >
                                                ดูตาราง ↓
                                            </a>
                                        </div>

                                        <div className="grid grid-cols-3 gap-2 text-center">
                                            <button
                                                type="button"
                                                onClick={() => setActiveModal({ type: 'available', year: mData.year, month: mData.month })}
                                                className="rounded-xl p-2 bg-slate-50/80 hover:bg-slate-100 transition-colors cursor-pointer"
                                                title="ดูรายการห้องว่าง"
                                            >
                                                <div className="text-[11px] font-medium text-slate-500">ว่าง</div>
                                                <div className="text-xl font-semibold text-[#0A2647] tabular-nums mt-0.5">{mData.totalAvailablePhysical}</div>
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() => setActiveModal({ type: 'waitlist', year: mData.year, month: mData.month })}
                                                className="rounded-xl p-2 bg-amber-50/60 hover:bg-amber-50 transition-colors cursor-pointer"
                                                title="ดูรายการคิวจอง"
                                            >
                                                <div className="text-[11px] font-medium text-amber-800">คิวใหม่</div>
                                                <div className="text-xl font-semibold text-amber-600 tabular-nums mt-0.5">{mData.newWaitlistsCount}</div>
                                                {mData.carriedOverCount > 0 && (
                                                    <div className="text-[10px] font-medium text-amber-700 tabular-nums">+ทบ {mData.carriedOverCount}</div>
                                                )}
                                            </button>

                                            <div className="rounded-xl p-2 bg-emerald-50/60">
                                                <div className="text-[11px] font-medium text-emerald-800">สุทธิ</div>
                                                <div
                                                    className={`text-xl font-semibold tabular-nums mt-0.5 ${
                                                        mData.totalNetQuota < 0
                                                            ? 'text-red-600'
                                                            : mData.totalNetQuota === 0
                                                            ? 'text-slate-500'
                                                            : 'text-emerald-600'
                                                    }`}
                                                >
                                                    {mData.totalNetQuota}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {activeModal?.type === 'available' && modalMonthData && (
                            <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                                <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-5xl max-h-[82vh] flex flex-col shadow-lg overflow-hidden">
                                    <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center shrink-0">
                                        <div>
                                            <h2 className="text-base font-semibold text-[#0A2647]">รายการห้องว่างทั้งหมด (Physical)</h2>
                                            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                                                รอบบิล {monthsTH[modalMonthData.month - 1]} {modalMonthData.year} · {modalMonthData.availableRoomsList.length} ห้อง
                                            </p>
                                        </div>
                                        <button
                                            onClick={() => setActiveModal(null)}
                                            aria-label="ปิดหน้าต่าง"
                                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                                        >
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                            </svg>
                                        </button>
                                    </div>

                                    <div className="overflow-auto flex-1">
                                        <table className="min-w-full text-left text-sm text-slate-700 border-collapse">
                                            <thead className="bg-slate-50 text-slate-500 text-xs font-medium sticky top-0 border-b border-slate-200/80">
                                                <tr>
                                                    <th className="py-3 px-4">#</th>
                                                    <th className="py-3 px-4">ห้อง</th>
                                                    <th className="py-3 px-4">ประเภท</th>
                                                    <th className="py-3 px-4">ครัว</th>
                                                    <th className="py-3 px-4">วิว</th>
                                                    <th className="py-3 px-4">อาคาร</th>
                                                    <th className="py-3 px-4">สถานะว่าง</th>
                                                    <th className="py-3 px-4 text-right">เมนู</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {modalMonthData.availableRoomsList.map((r: any, idx: number) => {
                                                    const { availableFrom } = getRoomAvailability(contracts, r.id, modalMonthData.checkStart);
                                                    const availText = getRoomAvailabilityText(contracts, r.id, modalMonthData.checkStart);
                                                    const gapInfo = computeGapInfo(new Date(modalMonthData.checkStart), availableFrom);
                                                    return (
                                                        <tr key={r.id} className="hover:bg-slate-50/70 transition-colors">
                                                            <td className="py-3 px-4 align-top text-slate-400 tabular-nums">{idx + 1}</td>
                                                            <td className="py-3 px-4 align-top">
                                                                <div className="font-medium text-slate-800">ห้อง {r.room_number}</div>
                                                                <div className="text-xs text-slate-400 tabular-nums">ID: {r.id}</div>
                                                            </td>
                                                            <td className="py-3 px-4 align-top">{r.room_type || '-'}</td>
                                                            <td className="py-3 px-4 align-top">{r.kitchen_type || '-'}</td>
                                                            <td className="py-3 px-4 align-top">{r.view_direction || '-'}</td>
                                                            <td className="py-3 px-4 align-top">{r.building || '-'}</td>
                                                            <td className="py-3 px-4 align-top">
                                                                <div className="text-xs font-medium text-slate-600">{availText}</div>
                                                                {gapInfo && (
                                                                    <div className="text-xs mt-1 inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200/70 text-amber-700 font-medium tabular-nums">
                                                                        อยู่ชั่วคราว {gapInfo.totalDays} วัน (ถึง {gapInfo.untilStr})
                                                                    </div>
                                                                )}
                                                            </td>
                                                            <td className="py-3 px-4 align-top text-right">
                                                                <Link href="/bookings" className="text-xs font-medium text-[#0A2647] hover:underline">
                                                                    ดูรายละเอียด
                                                                </Link>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                                {modalMonthData.availableRoomsList.length === 0 && (
                                                    <tr>
                                                        <td colSpan={8} className="p-8 text-center text-sm text-slate-400">
                                                            ไม่มีห้องว่างในรอบนี้
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>
                        )}

                        {activeModal?.type === 'waitlist' && modalMonthData && (
                            <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                                <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-5xl max-h-[82vh] flex flex-col shadow-lg overflow-hidden">
                                    <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center shrink-0">
                                        <div>
                                            <h2 className="text-base font-semibold text-[#0A2647]">รายละเอียดคิวจองล่วงหน้า</h2>
                                            <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2 tabular-nums">
                                                <span>รอบบิล {monthsTH[modalMonthData.month - 1]} {modalMonthData.year} · {modalMonthData.combined.length} คิว</span>
                                                {modalMonthData.carriedOverCount > 0 && (
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200/70 text-amber-700 font-medium">
                                                        ทบจากเดือนก่อน {modalMonthData.carriedOverCount} คิว
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => setActiveModal(null)}
                                            aria-label="ปิดหน้าต่าง"
                                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                                        >
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                            </svg>
                                        </button>
                                    </div>

                                    <div className="overflow-auto flex-1">
                                        <table className="min-w-full text-left text-sm text-slate-700 border-collapse">
                                            <thead className="bg-slate-50 text-slate-500 text-xs font-medium sticky top-0 border-b border-slate-200/80">
                                                <tr>
                                                    <th className="py-3 px-4">#</th>
                                                    <th className="py-3 px-4">ชื่อ</th>
                                                    <th className="py-3 px-4">ประเภทห้อง</th>
                                                    <th className="py-3 px-4">ครัว</th>
                                                    <th className="py-3 px-4">วิว</th>
                                                    <th className="py-3 px-4">วันที่เริ่ม</th>
                                                    <th className="py-3 px-4">วันที่สิ้นสุด</th>
                                                    <th className="py-3 px-4">สถานะ</th>
                                                    <th className="py-3 px-4 text-right">เมนู</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {modalMonthData.combined.map((w: any, idx: number) => (
                                                    <tr key={w.id} className="hover:bg-slate-50/70 transition-colors">
                                                        <td className="py-3 px-4 align-top text-slate-400 tabular-nums">{idx + 1}</td>
                                                        <td className="py-3 px-4 align-top">
                                                            <div className="font-medium text-slate-800">{w.name || '-'}</div>
                                                            <div className="text-xs text-slate-400 tabular-nums">ID: {w.id}</div>
                                                            {modalMonthData.carriedOverIdSet.has(w.id) && (
                                                                <span className="inline-block text-xs text-amber-700 font-medium mt-1">ทบจากเดือนก่อน</span>
                                                            )}
                                                        </td>
                                                        <td className="py-3 px-4 align-top">{w.room_type || '-'}</td>
                                                        <td className="py-3 px-4 align-top">{w.kitchen_type || '-'}</td>
                                                        <td className="py-3 px-4 align-top">{w.view_preference || '-'}</td>
                                                        <td className="py-3 px-4 align-top tabular-nums">{formatDateTH(w.start_date) || '-'}</td>
                                                        <td className="py-3 px-4 align-top tabular-nums">{formatDateTH(w.end_date) || '-'}</td>
                                                        <td className="py-3 px-4 align-top">{w.status || '-'}</td>
                                                        <td className="py-3 px-4 align-top text-right">
                                                            <Link href={`/allocate/${w.id}`} className="text-xs font-medium text-[#0A2647] hover:underline">
                                                                จัดสรร
                                                            </Link>
                                                        </td>
                                                    </tr>
                                                ))}
                                                {modalMonthData.combined.length === 0 && (
                                                    <tr>
                                                        <td colSpan={9} className="p-8 text-center text-sm text-slate-400">
                                                            ไม่มีคิวที่ตรงกับเงื่อนไขในรอบนี้
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Date Picker Card */}
                        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs max-w-3xl">
                            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                                <div className="flex items-center gap-2 text-sm font-semibold text-[#0A2647]">
                                    <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
                                    </svg>
                                    {viewMode === '3m' ? 'เลือกเดือนเริ่มต้น (แสดง 3 เดือนต่อเนื่อง)' : 'เลือกรอบบิลเดือนที่ลูกค้าต้องการเข้าพัก'}
                                </div>

                                <div className="flex items-center gap-2">
                                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                                        <button
                                            type="button"
                                            onClick={() => setViewMode('3m')}
                                            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                                viewMode === '3m' ? 'bg-[#0A2647] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                                            }`}
                                        >
                                            3 เดือน
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setViewMode('1m')}
                                            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                                viewMode === '1m' ? 'bg-[#0A2647] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                                            }`}
                                        >
                                            1 เดือน
                                        </button>
                                    </div>

                                    <div className="inline-flex items-center gap-1">
                                        <button
                                            type="button"
                                            onClick={() => shiftMonth(viewMode === '3m' ? -3 : -1)}
                                            className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                                            title="เลื่อนย้อนหลัง"
                                        >
                                            ← ก่อนหน้า
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => shiftMonth(viewMode === '3m' ? 3 : 1)}
                                            className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                                            title="เลื่อนถัดไป"
                                        >
                                            ถัดไป →
                                        </button>
                                    </div>
                                </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-medium text-slate-500 mb-1.5">
                                        {viewMode === '3m' ? 'เดือนเริ่มต้น' : 'เดือน'}
                                    </label>
                                    <select
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer font-medium"
                                        value={selectedMonth}
                                        onChange={(e) => setSelectedMonth(Number(e.target.value))}
                                    >
                                        {monthsTH.map((m, i) => (
                                            <option key={i} value={i + 1}>{m}</option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-slate-500 mb-1.5">ปี (ค.ศ.)</label>
                                    <select
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer font-medium tabular-nums"
                                        value={selectedYear}
                                        onChange={(e) => setSelectedYear(Number(e.target.value))}
                                    >
                                        {years.map((y) => (
                                            <option key={y} value={y}>{y}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            {viewMode === '3m' && monthsSimulation.length > 0 ? (
                                <p className="text-xs text-slate-500 mt-3 tabular-nums">
                                    ช่วงที่แสดงผล:{' '}
                                    <span className="font-medium text-slate-700">
                                        {monthsTH[monthsSimulation[0].month - 1]} {monthsSimulation[0].year} –{' '}
                                        {monthsTH[monthsSimulation[monthsSimulation.length - 1].month - 1]} {monthsSimulation[monthsSimulation.length - 1].year}
                                    </span>
                                </p>
                            ) : (
                                <p className="text-xs text-slate-500 mt-3 tabular-nums">
                                    ระยะเวลาคำนวณ 1 ปี: <span className="font-medium text-slate-700">{formatDateTH(checkStart)} – {formatDateTH(checkEnd)}</span>
                                </p>
                            )}
                        </div>

                        {/* Availability Matrix */}
                        <div className="space-y-6">
                            {monthsSimulation.map((mData, mIdx) => (
                                <div key={mData.key} id={`month-${mData.key}`} className="space-y-3 scroll-mt-6">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <div className="flex items-center gap-2">
                                            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 0 1-1.125-1.125M3.375 19.5h7.5c.621 0 1.125-.504 1.125-1.125m-9.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-7.5A1.125 1.125 0 0 1 12 18.375m9.75-12.75c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125m19.5 0v1.5c0 .621-.504 1.125-1.125 1.125M2.25 5.625v1.5c0 .621.504 1.125 1.125 1.125m0 0h17.25m-17.25 0h7.5c.621 0 1.125.504 1.125 1.125M3.375 8.25c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m17.25-3.75h-7.5c-.621 0-1.125.504-1.125 1.125m8.625-1.125c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h7.5m-7.5 0c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125M12 10.875v-1.5m0 1.5c0 .621-.504 1.125-1.125 1.125M12 10.875c0 .621.504 1.125 1.125 1.125m-2.25 0c.621 0 1.125.504 1.125 1.125M13.125 12h7.5m-7.5 0c-.621 0-1.125.504-1.125 1.125M20.625 12c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h7.5M12 14.625v-1.5m0 1.5c0 .621-.504 1.125-1.125 1.125M12 14.625c0 .621.504 1.125 1.125 1.125m-2.25 0c.621 0 1.125.504 1.125 1.125m0 1.5v-1.5m0 0c0-.621.504-1.125 1.125-1.125m0 0h7.5" />
                                            </svg>
                                            <h2 className="text-base font-semibold text-[#0A2647]">
                                                {viewMode === '3m'
                                                    ? `เดือนที่ ${mIdx + 1}: ${monthsTH[mData.month - 1]} ${mData.year}`
                                                    : 'สรุปห้องว่าง (หักคิวจองล่วงหน้าแล้ว)'}
                                            </h2>
                                            <span className="text-xs text-slate-500 tabular-nums">
                                                ({formatDateTH(mData.checkStart)} – {formatDateTH(mData.checkEnd)})
                                            </span>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setActiveModal({ type: 'available', year: mData.year, month: mData.month })}
                                                className="text-xs font-medium text-[#0A2647] bg-white border border-slate-200 hover:bg-slate-50 px-3 py-1.5 rounded-lg transition-colors cursor-pointer tabular-nums"
                                            >
                                                ห้องว่าง {mData.totalAvailablePhysical} ห้อง
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setActiveModal({ type: 'waitlist', year: mData.year, month: mData.month })}
                                                className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200/80 hover:bg-amber-100/70 px-3 py-1.5 rounded-lg transition-colors cursor-pointer tabular-nums"
                                            >
                                                คิว {mData.combined.length} คิว{mData.carriedOverCount > 0 ? ` (ทบ ${mData.carriedOverCount})` : ''}
                                            </button>
                                        </div>
                                    </div>

                                    <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
                                        <div className="overflow-x-auto">
                                            <table className="min-w-full text-left text-sm text-slate-800 border-collapse">
                                                <thead className="bg-slate-50 text-slate-700 font-medium text-sm">
                                                    <tr className="border-b border-slate-200">
                                                        <th rowSpan={3} className="p-4 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold border-r border-slate-200 text-center align-middle">
                                                            ประเภทห้อง
                                                        </th>
                                                        <th rowSpan={3} className="p-4 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100 font-semibold border-r border-slate-200 text-center align-middle max-w-[170px]">
                                                            โควตาจองห้อง<br />
                                                            <span className="text-xs text-amber-800 dark:text-amber-300 font-normal">(หลังหักคิวไม่ระบุห้อง)</span>
                                                        </th>
                                                        <th colSpan={2} className="py-3 px-4 bg-sky-50 dark:bg-sky-950/40 text-sky-950 dark:text-sky-100 font-semibold border-r border-slate-200 text-center">
                                                            ครัวหน้า
                                                        </th>
                                                        <th colSpan={2} className="py-3 px-4 bg-rose-50 dark:bg-rose-950/40 text-rose-950 dark:text-rose-100 font-semibold border-r border-slate-200 text-center">
                                                            ครัวหลัง
                                                        </th>
                                                        <th rowSpan={3} className="p-4 bg-purple-50 dark:bg-purple-950/40 text-purple-950 dark:text-purple-100 font-semibold text-center align-middle">
                                                            ไม่ระบุครัว/ทิศ
                                                        </th>
                                                    </tr>
                                                    <tr className="border-b border-slate-200">
                                                        <th colSpan={2} className="py-2 px-3 bg-slate-100/80 text-slate-700 text-xs font-semibold border-r border-slate-200 text-center">
                                                            วิว
                                                        </th>
                                                        <th colSpan={2} className="py-2 px-3 bg-slate-100/80 text-slate-700 text-xs font-semibold border-r border-slate-200 text-center">
                                                            วิว
                                                        </th>
                                                    </tr>
                                                    <tr className="border-b border-slate-200">
                                                        <th className="py-2.5 px-3 text-slate-700 text-xs font-semibold border-r border-slate-200 text-center">
                                                            คอนโด (ตะวันตก)
                                                        </th>
                                                        <th className="py-2.5 px-3 text-slate-700 text-xs font-semibold border-r border-slate-200 text-center">
                                                            ซอยตั้งสิน (ตะวันออก)
                                                        </th>
                                                        <th className="py-2.5 px-3 text-slate-700 text-xs font-semibold border-r border-slate-200 text-center">
                                                            คอนโด (ตะวันตก)
                                                        </th>
                                                        <th className="py-2.5 px-3 text-slate-700 text-xs font-semibold border-r border-slate-200 text-center">
                                                            ซอยตั้งสิน (ตะวันออก)
                                                        </th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-200 bg-white">
                                                    {mData.matrixData.map((row: any) => {
                                                        const renderCell = (cell: any) => {
                                                            const isNegative = cell.net < 0;
                                                            const isZero = cell.net === 0;
                                                            const valueClass = isNegative
                                                                ? 'text-red-600'
                                                                : isZero
                                                                ? 'text-slate-600'
                                                                : 'text-[#0A2647]';
                                                            return (
                                                                <td className="p-4 text-center align-top border-r border-slate-200">
                                                                    <div className={`text-lg font-semibold tabular-nums ${valueClass}`}>
                                                                        {cell.net} <span className="text-sm font-normal text-slate-600">ห้อง</span>
                                                                    </div>
                                                                    <div className="text-xs text-slate-600 mt-1 tabular-nums">
                                                                        ว่าง {cell.available} / {cell.total}
                                                                    </div>
                                                                    {cell.waitlist > 0 && (
                                                                        <div className="mt-2 inline-flex items-center justify-center rounded-md bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-medium text-amber-800 tabular-nums">
                                                                            -{cell.waitlist} คิว
                                                                        </div>
                                                                    )}
                                                                </td>
                                                            );
                                                        };

                                                        return (
                                                            <tr key={row.key} className="hover:bg-slate-50/70 transition-colors">
                                                                <td className="p-4 font-semibold text-base text-slate-900 border-r border-slate-200 bg-slate-50/60">
                                                                    {row.display}
                                                                </td>
                                                                <td className="p-4 border-r border-slate-200 text-center bg-slate-50/60 align-top">
                                                                    <div
                                                                        className={`text-lg font-semibold tabular-nums ${
                                                                            row.netQuota < 0
                                                                                ? 'text-red-600'
                                                                                : row.netQuota === 0
                                                                                ? 'text-slate-600'
                                                                                : 'text-emerald-700'
                                                                        }`}
                                                                    >
                                                                        {row.netQuota} <span className="text-sm font-normal text-slate-600">ห้อง</span>
                                                                    </div>
                                                                    <div className="text-xs text-slate-600 mt-1 tabular-nums">
                                                                        ว่าง {row.totalAvailable} · คิว {row.waitlistCount}
                                                                    </div>
                                                                </td>
                                                                {renderCell(row.frontWest)}
                                                                {renderCell(row.frontEast)}
                                                                {renderCell(row.backWest)}
                                                                {renderCell(row.backEast)}
                                                                <td className="p-4 text-center align-top">
                                                                    {row.unspecified.waitlist > 0 ? (
                                                                        <div className="flex flex-col items-center justify-center">
                                                                            <div className="bg-slate-50 border border-slate-200 px-3 py-2 rounded-lg w-full">
                                                                                <div className="text-base font-semibold text-slate-900 tabular-nums">
                                                                                    {row.unspecified.waitlist} <span className="text-sm font-normal text-slate-600">คิว</span>
                                                                                </div>
                                                                                <div className="text-xs text-slate-600 mt-0.5">
                                                                                    รอจับคู่ห้อง
                                                                                </div>
                                                                            </div>
                                                                            <div className="text-xs text-slate-500 mt-1.5">
                                                                                หักลบในยอดแล้ว
                                                                            </div>
                                                                        </div>
                                                                    ) : (
                                                                        <span className="text-slate-400 font-medium">-</span>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}