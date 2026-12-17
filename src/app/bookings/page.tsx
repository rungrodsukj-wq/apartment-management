// src/app/bookings/page.tsx
'use client';

import { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canEditPage, canDeletePage } from '../../lib/permissions';
import { logAudit, describeChanges } from '../../lib/audit';
import { isOverlap, isRoomAvailable, getRoomFreeWindow, computeLockedRooms } from '../../lib/availability';

const pad = (value: number) => String(value).padStart(2, '0');
const parseDateFromYYYYMMDD = (dateStr: string) => {
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(year, month - 1, day);
};
const formatDateInput = (date: Date) => {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const addDays = (dateStr: string, days: number) => {
    const d = parseDateFromYYYYMMDD(dateStr);
    d.setDate(d.getDate() + days);
    return formatDateInput(d);
};
const addYears = (dateStr: string, years: number) => {
    const d = parseDateFromYYYYMMDD(dateStr);
    d.setFullYear(d.getFullYear() + years);
    return formatDateInput(d);
};
const addMonths = (dateStr: string, months: number) => {
    if (!dateStr) return '';
    const d = parseDateFromYYYYMMDD(dateStr);
    if (Number.isNaN(d.getTime())) return '';
    const nd = new Date(d);
    nd.setMonth(nd.getMonth() + months);
    return formatDateInput(nd);
};
const isValidDateRange = (start: string, end: string) => {
    return !!start && !!end && parseDateFromYYYYMMDD(start).getTime() <= parseDateFromYYYYMMDD(end).getTime();
};

export default function BookingsPage() {
    const { profile } = useAuth();
    const isEditable = canEditPage(profile, 'bookings');

    const [contracts, setContracts] = useState<any[]>([]);
    const [rooms, setRooms] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [intentions, setIntentions] = useState<any[]>([]);

    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [editForm, setEditForm] = useState<any>(null);
    const [editRoomPicker, setEditRoomPicker] = useState<'temp' | 'main' | 'move' | null>(null);
    const [selectedRoomForDetail, setSelectedRoomForDetail] = useState<any | null>(null);

    // ── Create booking state ──
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [createForm, setCreateForm] = useState<any>({
        tenant_name: '',
        actual_check_in_date: '',
        contract_start_date: '',
        contract_end_date: '',
        main_room_id: '',
        main_start_date: '',
        main_end_date: '',
        has_temp_room: false,
        temp_room_id: '',
        temp_start_date: '',
        temp_end_date: '',
        status: 'active',
        monthly_rent: '',
        parent_contract_id: null,
        bed_size: '3.5 ฟุต',
    });
    const [isShortTermContract, setIsShortTermContract] = useState(false);
    const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
    const [cancelContractId, setCancelContractId] = useState<string | null>(null);
    const [cancelEndDate, setCancelEndDate] = useState(formatDateInput(new Date()));
    const [cancelTenantName, setCancelTenantName] = useState('');
    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [deleteContractId, setDeleteContractId] = useState<string | null>(null);
    const [deleteTenantName, setDeleteTenantName] = useState('');
    const [deleteContractData, setDeleteContractData] = useState<any | null>(null);

    const [roomFilters, setRoomFilters] = useState({
        building: '',
        floor: '',
        room_type: '',
        kitchen: '',
        view: '',
        search: '',
    });
    const [listFilters, setListFilters] = useState({
        building: '',
        room_type: '',
        kitchen: '',
        view: '',
        status: 'active',
        search: '',
    });

    const [showNeedsActionFilter, setShowNeedsActionFilter] = useState(false);

    const [waitlists, setWaitlists] = useState<any[]>([]);
    const searchParams = useSearchParams();

    const buildingOptions = Array.from(new Set(rooms.map((r: any) => r.building).filter(Boolean))).sort((a: string, b: string) => a.localeCompare(b));
    const floorOptions = Array.from(new Set(rooms.map((r: any) => r.floor != null ? String(r.floor) : '').filter(Boolean))).sort((a, b) => Number(a) - Number(b));
    const roomTypeOptions = Array.from(new Set(rooms.map((r: any) => r.room_type).filter(Boolean))).sort((a: string, b: string) => a.localeCompare(b));
    const kitchenOptions = Array.from(new Set(rooms.map((r: any) => r.kitchen_type).filter(Boolean))).sort((a: string, b: string) => a.localeCompare(b));
    const viewOptions = Array.from(new Set(rooms.map((r: any) => r.view_direction).filter(Boolean))).sort((a: string, b: string) => a.localeCompare(b));

    const applyRoomFilters = (room: any) => {
        if (roomFilters.building && room.building !== roomFilters.building) return false;
        if (roomFilters.floor && String(room.floor) !== roomFilters.floor) return false;
        if (roomFilters.room_type && room.room_type !== roomFilters.room_type) return false;
        if (roomFilters.kitchen && room.kitchen_type !== roomFilters.kitchen) return false;
        if (roomFilters.view && room.view_direction !== roomFilters.view) return false;
        if (roomFilters.search) {
            const query = roomFilters.search.toLowerCase().trim();
            if (query) {
                const matches = [
                    room.room_number ? String(room.room_number).toLowerCase() : '',
                    room.room_type ? String(room.room_type).toLowerCase() : '',
                    room.kitchen_type ? String(room.kitchen_type).toLowerCase() : '',
                    room.view_direction ? String(room.view_direction).toLowerCase() : '',
                    room.building ? String(room.building).toLowerCase() : '',
                ];
                if (!matches.some((value) => value.includes(query))) return false;
            }
        }
        return true;
    };

    const refreshContractStatuses = async (contractRows: any[]) => {
        const today = formatDateInput(new Date());
        const expiredIds = contractRows
            .filter((c: any) => c.status !== 'cancelled' && c.contract_end_date && c.contract_end_date < today)
            .map((c: any) => c.id);
        const upcomingToActiveIds = contractRows
            .filter((c: any) => c.status === 'upcoming' && c.contract_start_date && c.contract_start_date <= today && (!c.contract_end_date || c.contract_end_date >= today))
            .map((c: any) => c.id);

        if (expiredIds.length === 0 && upcomingToActiveIds.length === 0) {
            return false;
        }

        if (expiredIds.length > 0) {
            const { error } = await supabase
                .from('contracts')
                .update({ status: 'completed' })
                .in('id', expiredIds);
            if (error) console.warn('Failed to complete expired contracts', error.message);
        }

        if (upcomingToActiveIds.length > 0) {
            const { error } = await supabase
                .from('contracts')
                .update({ status: 'active' })
                .in('id', upcomingToActiveIds);
            if (error) console.warn('Failed to activate upcoming contracts', error.message);
        }

        return true;
    };

    useEffect(() => {
        fetchData();
    }, []);

    useEffect(() => {
        if (isEditable && searchParams.get('quickAction') === 'newBooking') {
            setIsCreateModalOpen(true);
        }
    }, [searchParams, isEditable]);

    async function fetchData() {
        setLoading(true);
        const { data: cData } = await supabase.from('contracts').select('*').order('created_at', { ascending: false });
        const { data: rData } = await supabase.from('rooms').select('*').order('room_number');
        const { data: wData } = await supabase.from('waitlists').select('*');
        const { data: iData } = await supabase.from('renewal_intentions').select('*');

        const roomData = rData || [];
        if (rData) setRooms(rData);
        if (wData) setWaitlists(wData);
        if (iData) setIntentions(iData);

        if (cData) {
            const sortedContracts = sortContractsByCurrentRoom(cData, roomData);
            setContracts(sortedContracts);
            const refreshed = await refreshContractStatuses(cData);
            if (refreshed) {
                const { data: refreshedCData } = await supabase.from('contracts').select('*').order('created_at', { ascending: false });
                if (refreshedCData) {
                    setContracts(sortContractsByCurrentRoom(refreshedCData, roomData));
                }
            }
        }
        setLoading(false);
    }

    const getRoomNumber = (roomId: string) => {
        if (!roomId) return '-';
        const room = rooms.find(r => r.id === roomId);
        if (!room) return 'ไม่ทราบ';
        return `${room.room_number}`;
    };

    const getonlyRoomNumber = (roomId: string) => {
        if (!roomId) return '-';
        const room = rooms.find(r => r.id === roomId);
        if (!room) return 'ไม่ทราบ';
        return `${room.room_number}`;
    };

    const getCurrentRoomId = (contract: any) => {
        const today = formatDateInput(new Date());
        const isDateInRange = (start?: string, end?: string) => {
            return !!start && !!end && start <= today && today <= end;
        };

        if (contract.move_to_room_id && isDateInRange(contract.move_start_date, contract.move_end_date)) {
            return contract.move_to_room_id;
        }
        if (contract.temp_room_id && isDateInRange(contract.temp_start_date, contract.temp_end_date)) {
            return contract.temp_room_id;
        }
        return contract.main_room_id || '';
    };

    const getDisplayStatus = (contract: any) => {
        if (contract.status === 'cancelled') return 'cancelled';
        if (contract.status === 'completed') return 'completed';
        const isBeforeCheckIn = contract.actual_check_in_date && new Date(contract.actual_check_in_date) > new Date();
        return isBeforeCheckIn ? 'upcoming' : contract.status;
    };

    const filteredContracts = useMemo(() => {
        return contracts.filter((contract) => {
            const displayStatus = getDisplayStatus(contract);
            if (listFilters.status === 'active' && displayStatus !== 'active') return false;
            if (listFilters.status === 'upcoming' && displayStatus !== 'upcoming') return false;
            if (listFilters.status === 'active_upcoming' && displayStatus !== 'active' && displayStatus !== 'upcoming') return false;
            if (listFilters.status === 'completed' && displayStatus !== 'completed') return false;

            // If the "ต้องดำเนินการ" filter is active, only include contracts without a main room
            if (showNeedsActionFilter) {
                if (contract.main_room_id) return false;
                if (contract.status === 'cancelled') return false;
            }

            const currentRoomId = getCurrentRoomId(contract);
            const room = rooms.find((r: any) => r.id === currentRoomId) || null;

            if (listFilters.building && room?.building !== listFilters.building) return false;
            if (listFilters.room_type && room?.room_type !== listFilters.room_type) return false;
            if (listFilters.kitchen && room?.kitchen_type !== listFilters.kitchen) return false;
            if (listFilters.view && room?.view_direction !== listFilters.view) return false;

            if (listFilters.search.trim()) {
                const query = listFilters.search.trim().toLowerCase();
                const values = [
                    contract.tenant_name || '',
                    contract.status || '',
                    room?.room_number ? String(room.room_number) : '',
                    room?.room_type || '',
                    room?.kitchen_type || '',
                    room?.view_direction || '',
                    room?.building || '',
                    room?.floor != null ? String(room.floor) : ''
                ].map((value) => value.toLowerCase());

                if (!values.some((value) => value.includes(query))) {
                    return false;
                }
            }

            return true;
        });
    }, [contracts, rooms, listFilters, showNeedsActionFilter]);

    const handleRoomClick = (roomId: string) => {
        const room = rooms.find(r => r.id === roomId);
        if (room) {
            setSelectedRoomForDetail(room);
        } else {
            alert('ไม่พบข้อมูลห้องพักนี้ในระบบ');
        }
    };

    const sortContractsByCurrentRoom = (contractsToSort: any[], roomData: any[]) => {
        const resolveRoomKey = (roomId: string) => {
            if (!roomId) return '~~~~';
            const room = roomData.find((r: any) => r.id === roomId);
            if (!room) return 'zzzz';
            const roomNumber = String(room.room_number || '').padStart(10, '0');
            const building = room.building || '';
            const floor = room.floor != null ? String(room.floor).padStart(2, '0') : '';
            return `${roomNumber}|${building}|${floor}`;
        };

        const statusPriority: Record<string, number> = {
            active: 0,
            upcoming: 1,
            completed: 2,
            cancelled: 3,
        };

        const getEffectiveStatus = (contract: any) => {
            if (contract.status === 'cancelled') return 'cancelled';
            if (contract.actual_check_in_date && contract.actual_check_in_date > formatDateInput(new Date())) {
                return 'upcoming';
            }
            return contract.status;
        };

        return [...contractsToSort].sort((a, b) => {
            const roomA = getCurrentRoomId(a);
            const roomB = getCurrentRoomId(b);
            const keyA = resolveRoomKey(roomA);
            const keyB = resolveRoomKey(roomB);
            if (keyA < keyB) return -1;
            if (keyA > keyB) return 1;

            const statusA = statusPriority[getEffectiveStatus(a)] ?? 4;
            const statusB = statusPriority[getEffectiveStatus(b)] ?? 4;
            if (statusA !== statusB) return statusA - statusB;

            return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        });
    };

    const renderRoomButtonGrid = (
        roomList: any[],
        selectedId: string | null | undefined,
        onSelect: (roomId: string) => void,
        options?: { searchStart?: string; searchEnd?: string }
    ) => {
        if (!roomList.length) {
            return <p className="text-sm text-slate-500">ไม่มีห้องให้เลือกในช่วงเวลาที่กำหนด</p>;
        }

        return (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {roomList.map((room) => {
                    const isSelected = selectedId === room.id;
                    const freeWindow = options?.searchStart && options?.searchEnd
                        ? getRoomFreeWindow(contracts, room.id, options.searchStart, options.searchEnd)
                        : null;
                    const formatWindowDate = (date: string) => formatDateTH(date) || null;
                    return (
                        <button
                            key={room.id}
                            type="button"
                            onClick={() => onSelect(room.id)}
                            className={`text-left rounded-xl p-4 min-h-[136px] border transition-colors ${isSelected ? 'border-[#0A2647] bg-slate-50 ring-2 ring-[#0A2647]/15 dark:border-[#e8d8c3]/40 dark:bg-white/10' : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'}`}
                        >
                            <p className="text-base font-semibold text-slate-900">ห้อง {room.room_number}</p>
                            <div className="mt-2.5 text-sm text-slate-600 leading-6 space-y-1">
                                <p>{room.room_type || '-'} | ครัว{room.kitchen_type || '-'} | วิว{room.view_direction || '-'}</p>
                                <p>{room.building ? `ตึก ${room.building}` : 'ตึก -'} · {room.floor != null ? `ชั้น ${room.floor}` : 'ชั้น -'}</p>
                                {freeWindow && (
                                    <p className="text-xs text-slate-500 flex items-center gap-1.5 mt-1 tabular-nums">
                                        <svg className="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" /></svg>
                                        ว่าง: {formatWindowDate(freeWindow.start) ?? 'ตั้งแต่ต้น'} — {formatWindowDate(freeWindow.end) ?? 'ไม่มีกำหนด'}
                                    </p>
                                )}
                            </div>
                        </button>
                    );
                })}
            </div>
        );
    };

    const calculateRelativeShiftedDate = (oldReference: string, targetDate: string, newReference: string) => {
        if (!oldReference || !targetDate || !newReference) return targetDate;

        const oldRefDate = parseDateFromYYYYMMDD(oldReference);
        const target = parseDateFromYYYYMMDD(targetDate);
        const newRefDate = parseDateFromYYYYMMDD(newReference);

        if (Number.isNaN(oldRefDate.getTime()) || Number.isNaN(target.getTime()) || Number.isNaN(newRefDate.getTime())) {
            return targetDate;
        }

        const deltaDays = Math.round((target.getTime() - oldRefDate.getTime()) / (1000 * 60 * 60 * 24));
        newRefDate.setDate(newRefDate.getDate() + deltaDays);
        return formatDateInput(newRefDate);
    };

    const handleCreateStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const raw = e.target.value;
        if (!raw) {
            setCreateForm({
                ...createForm,
                contract_start_date: '',
                contract_end_date: '',
                main_start_date: '',
                main_end_date: '',
                actual_check_in_date: createForm.actual_check_in_date || '',
            });
            return;
        }

        const [year, month] = raw.split('-');
        const startDate = `${year}-${month}-01`;
        const newEndDate = addDays(addYears(startDate, 1), -1);

        setCreateForm({
            ...createForm,
            contract_start_date: startDate,
            contract_end_date: newEndDate,
            main_start_date: startDate,
            main_end_date: newEndDate,
            actual_check_in_date: createForm.actual_check_in_date
                ? calculateRelativeShiftedDate(createForm.contract_start_date, createForm.actual_check_in_date, startDate)
                : startDate,
        });
    };

    const handleEditClick = (contract: any) => {
        const initialMainEndDate = !contract.move_start_date
            ? (contract.contract_end_date || contract.main_end_date || '')
            : (contract.main_end_date || '');

        setEditForm({
            ...contract,
            has_temp_room: !!contract.temp_room_id,
            main_end_date: initialMainEndDate,
        });
        setEditRoomPicker(null);
        setIsEditModalOpen(true);
    };

    const openCancelModal = (contract: any) => {
        setCancelContractId(contract.id);
        setCancelTenantName(contract.tenant_name || '');
        setCancelEndDate(formatDateInput(new Date()));
        setIsCancelModalOpen(true);
    };

    const handleCancelContract = async () => {
        if (!cancelContractId) return;

        // 1. ดึงข้อมูลสัญญาที่กำลังดำเนินการ
        const contract = contracts.find(c => c.id === cancelContractId);
        if (!contract) return;

        // 2. เช็คว่า cancelEndDate ห้ามมาก่อนวันเริ่มต้นสัญญา
        if (contract.contract_start_date && new Date(cancelEndDate) < new Date(contract.contract_start_date)) {
            alert('❌ วันที่สิ้นสุดสัญญาต้องไม่ก่อนวันเริ่มต้นสัญญา');
            return;
        }

        // 3. เตรียมข้อมูลอัปเดต (ไม่เปลี่ยน status ให้เป็นค่าเดิม)
        const updatePayload: any = {
            contract_end_date: cancelEndDate
        };

        // 4. เช็ควันสิ้นสุดห้อง Main, Temp, Move ถ้าเกินให้ปรับเป็น cancelEndDate
        if (contract.main_end_date && new Date(contract.main_end_date) > new Date(cancelEndDate)) {
            updatePayload.main_end_date = cancelEndDate;
        }
        if (contract.temp_end_date && new Date(contract.temp_end_date) > new Date(cancelEndDate)) {
            updatePayload.temp_end_date = cancelEndDate;
        }
        if (contract.move_end_date && new Date(contract.move_end_date) > new Date(cancelEndDate)) {
            updatePayload.move_end_date = cancelEndDate;
        }

        const { error } = await supabase
            .from('contracts')
            .update(updatePayload)
            .eq('id', cancelContractId);

        if (error) {
            alert('เกิดข้อผิดพลาด: ' + error.message);
        } else {
            await logAudit(profile, 'contracts', 'update', cancelContractId, 'แก้ไขวันสิ้นสุดสัญญา (ยกเลิก)', updatePayload);
            setIsCancelModalOpen(false);
            setCancelContractId(null);
            setCancelTenantName('');
            alert('ปรับเปลี่ยนวันสิ้นสุดสัญญาเรียบร้อยแล้ว');
            fetchData();
        }
    };

    const openDeleteModal = (contract: any) => {
        if (!profile || !canDeletePage(profile, 'bookings')) {
            alert('คุณไม่มีสิทธิ์ลบสัญญานี้');
            return;
        }
        setDeleteContractId(contract.id);
        setDeleteTenantName(contract.tenant_name || '');
        setDeleteContractData(contract); // 🔥 เก็บข้อมูลสัญญาไว้ใช้งานตอนสร้าง Waitlist
        setIsDeleteModalOpen(true);
    };

    const ensureWaitlistForUnassignedContract = async ({
        tenantName,
        waitlistId,
        contractData,
        originalRoom,
        specialRequest,
        allocationNote,
    }: {
        tenantName: string;
        waitlistId?: string | null;
        contractData?: any;
        originalRoom?: any;
        specialRequest: string;
        allocationNote: string;
    }) => {
        let existingWaitlistId: string | null = null;

        if (waitlistId) {
            const { data: byId, error: byIdErr } = await supabase
                .from('waitlists')
                .select('id')
                .eq('id', waitlistId)
                .limit(1);
            if (byIdErr) {
                console.warn('Waitlist lookup by id failed:', byIdErr.message);
            } else if (byId && byId.length > 0) {
                existingWaitlistId = byId[0].id;
            }
        }

        if (!existingWaitlistId && tenantName) {
            const { data: byName, error: byNameErr } = await supabase
                .from('waitlists')
                .select('id')
                .eq('name', tenantName)
                .order('created_at', { ascending: false })
                .limit(1);
            if (byNameErr) {
                console.warn('Waitlist lookup by name failed:', byNameErr.message);
            } else if (byName && byName.length > 0) {
                existingWaitlistId = byName[0].id;
            }
        }

        if (existingWaitlistId) {
            const { error: updateErr } = await supabase
                .from('waitlists')
                .update({ status: 'รอเลือกห้องให้' })
                .eq('id', existingWaitlistId);
            if (updateErr) {
                console.error('Waitlist Update Error:', updateErr);
                alert('ไม่สามารถอัปเดตสถานะ Waitlist ได้: ' + updateErr.message);
            }
            return;
        }

        const todayStr = formatDateInput(new Date());
        const { error: insertErr } = await supabase
            .from('waitlists')
            .insert([
                {
                    name: tenantName,
                    status: 'รอเลือกห้องให้',
                    room_type: originalRoom?.room_type || 'ไม่ระบุ',
                    kitchen_type: originalRoom?.kitchen_type || 'ไม่ระบุ',
                    view_preference: originalRoom?.view_direction || 'ไม่ระบุ',
                    start_date: contractData?.contract_start_date || todayStr,
                    end_date: contractData?.contract_end_date || todayStr,
                    bed_size: contractData?.bed_size || 'ไม่ระบุ',
                    special_request: specialRequest,
                    preferred_floors: [],
                    allocation_note: allocationNote,
                }
            ]);

        if (insertErr) {
            console.error('Waitlist Insert Error:', insertErr);
            alert('ไม่สามารถสร้าง Waitlist อัตโนมัติได้: ' + insertErr.message);
        }
    };

    const handleDeleteContract = async () => {
        if (!deleteContractId) return;
        if (!profile || !canDeletePage(profile, 'bookings')) {
            alert('คุณไม่มีสิทธิ์ลบสัญญานี้');
            setIsDeleteModalOpen(false);
            return;
        }

        try {
            // -----------------------------------------------------------
            // 🌟 1. จัดการระบบ Waitlist (ตรวจสอบก่อนว่ามีชื่ออยู่แล้วหรือไม่)
            // -----------------------------------------------------------
            const currentRoom = rooms.find(r => r.id === deleteContractData?.main_room_id);
            await ensureWaitlistForUnassignedContract({
                tenantName: deleteTenantName,
                waitlistId: deleteContractData?.waitlist_id,
                contractData: deleteContractData,
                originalRoom: currentRoom,
                specialRequest: 'ย้ายมาจากสัญญาเก่าที่ถูกลบ',
                allocationNote: `สร้างอัตโนมัติเนื่องจากลบสัญญา (ห้องเดิม: ${currentRoom?.room_number || '-'})`,
            });
            // -----------------------------------------------------------

            // 2. ลบข้อมูลสัญญาตามขั้นตอนเดิม
            const { data: existingIntents } = await supabase.from('renewal_intentions').select('*').eq('contract_id', deleteContractId);
            if (existingIntents && existingIntents.length > 0) {
                await supabase.from('renewal_intentions').delete().eq('contract_id', deleteContractId);
            }

            if (deleteContractData?.parent_contract_id) {
                const { error: revertErr } = await supabase
                    .from('renewal_intentions')
                    .update({ intention: 'pending', updated_at: new Date().toISOString() })
                    .eq('contract_id', deleteContractData.parent_contract_id);
                if (revertErr) {
                    console.warn('Failed to revert parent contract renewal intention:', revertErr);
                } else {
                    await logAudit(profile, 'renewal_intentions', 'update', deleteContractData.parent_contract_id, 'รีเซ็ตสถานะกลับเป็นรอตอบกลับ (เนื่องจากสัญญาต่ออายุถูกลบ)', { intention: 'pending' });
                }
            }

            const { error: delContractErr } = await supabase.from('contracts').delete().eq('id', deleteContractId);
            if (delContractErr) {
                alert('เกิดข้อผิดพลาดในการลบสัญญา: ' + delContractErr.message);
                return;
            }

            await logAudit(profile, 'contracts', 'delete', deleteContractId, 'ลบสัญญาเช่า', {});
            setIsDeleteModalOpen(false);
            setDeleteContractId(null);
            setDeleteTenantName('');
            setDeleteContractData(null);

            alert('ลบสัญญาและอัปเดต Waitlist เรียบร้อยแล้ว');
            fetchData();
        } catch (e) {
            console.warn('Failed to delete contract', e);
            alert('เกิดข้อผิดพลาดในการลบสัญญา');
        }
    };

    const handleRenewContract = (oldContract: any) => {
        const today = formatDateInput(new Date());
        const isOldContractExpired = oldContract.contract_end_date < today;

        const newStartDateStr = oldContract.contract_end_date
            ? addDays(oldContract.contract_end_date, 1)
            : today;

        const newEndDateStr = addDays(addYears(newStartDateStr, 1), -1);
        const newStatus = isOldContractExpired ? 'active' : 'upcoming';

        setCreateForm({
            tenant_name: oldContract.tenant_name,
            actual_check_in_date: newStartDateStr,
            contract_start_date: newStartDateStr,
            contract_end_date: newEndDateStr,
            main_room_id: oldContract.move_to_room_id || oldContract.main_room_id,
            main_start_date: newStartDateStr,
            main_end_date: newEndDateStr,
            has_temp_room: false,
            temp_room_id: '',
            temp_start_date: '',
            temp_end_date: '',
            status: newStatus,
            monthly_rent: oldContract.monthly_rent ?? '',
            parent_contract_id: oldContract.id,
            bed_size: oldContract.bed_size || '3.5 ฟุต',
        });
        setIsShortTermContract(false);
        setIsCreateModalOpen(true);
    };

    useEffect(() => {
        if (!loading && contracts.length > 0) {
            const params = new URLSearchParams(window.location.search);
            const renewContractId = params.get('renewContractId');
            if (renewContractId) {
                const contractToRenew = contracts.find((c: any) => c.id === renewContractId);
                if (contractToRenew) {
                    handleRenewContract(contractToRenew);
                    const url = new URL(window.location.href);
                    url.searchParams.delete('renewContractId');
                    window.history.replaceState(null, '', url.pathname + url.search);
                }
            }
        }
    }, [loading, contracts]);

    const handleMoveStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (!editForm) return;
        if (newDate) {
            let clamped = newDate;
            const minAllowedDate = editForm.main_start_date || editForm.actual_check_in_date || editForm.contract_start_date;
            
            if (minAllowedDate && new Date(newDate) < new Date(minAllowedDate)) {
                clamped = minAllowedDate;
                alert(`วันที่ย้ายเข้าห้องใหม่ต้องไม่เร็วกว่าวันเข้าอยู่ห้องหลัก (${new Date(minAllowedDate).toLocaleDateString('th-TH')})`);
            }
            
            if (editForm.contract_end_date && new Date(clamped) > new Date(editForm.contract_end_date)) {
                clamped = editForm.contract_end_date;
            }
            
            setEditForm({
                ...editForm,
                move_start_date: clamped,
                move_end_date: editForm.contract_end_date || editForm.move_end_date,
                main_end_date: clamped,
            });
        } else {
            setEditForm({
                ...editForm,
                move_start_date: '',
                main_end_date: '',
            });
        }
    };

    const handleTempEndDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (!editForm) return;
        if (newDate) {
            // Clamp temp_end_date to contract_end_date if present
            let clamped = newDate;
            if (editForm.contract_end_date && new Date(newDate) > new Date(editForm.contract_end_date)) {
                clamped = editForm.contract_end_date;
            }
            setEditForm({
                ...editForm,
                temp_end_date: clamped,
                main_start_date: clamped,
            });
        } else {
            setEditForm({ ...editForm, temp_end_date: '', main_start_date: '' });
        }
    };

    const handleEditTempStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (!editForm) return;
        if (!newDate) {
            setEditForm({ ...editForm, temp_start_date: '' });
            return;
        }

        let clampedMainEnd = newDate;
        if (editForm.contract_end_date && new Date(newDate) > new Date(editForm.contract_end_date)) {
            clampedMainEnd = editForm.contract_end_date;
        }

        // Default temp_end_date = temp_start_date + 2 months, clamped to contract_end_date if present
        const proposedEnd = addMonths(newDate, 2);
        const tempEnd = (editForm.contract_end_date && proposedEnd && new Date(proposedEnd) > new Date(editForm.contract_end_date))
            ? editForm.contract_end_date
            : proposedEnd || '';

        setEditForm({
            ...editForm,
            temp_start_date: newDate,
            temp_end_date: tempEnd,
            main_end_date: clampedMainEnd,
        });
    };

    const handleEditMainEndDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (!editForm) return;
        const shouldSyncMoveStart = Boolean(editForm.move_to_room_id || editForm.move_start_date);
        if (!newDate) {
            setEditForm({
                ...editForm,
                main_end_date: '',
                ...(shouldSyncMoveStart ? { move_start_date: '' } : {}),
            });
            return;
        }
        let clamped = newDate;
        if (editForm.contract_end_date && new Date(newDate) > new Date(editForm.contract_end_date)) {
            clamped = editForm.contract_end_date;
        }
        setEditForm({
            ...editForm,
            main_end_date: clamped,
            ...(shouldSyncMoveStart ? { move_start_date: clamped } : {}),
        });
    };

    const handleEditMainStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (!editForm) return;
        if (newDate) {
            setEditForm({
                ...editForm,
                main_start_date: newDate,
                temp_end_date: editForm.has_temp_room ? newDate : editForm.temp_end_date,
            });
        } else {
            setEditForm({ ...editForm, main_start_date: '', temp_end_date: editForm.has_temp_room ? '' : editForm.temp_end_date });
        }
    };

    const handleCreateTempEndDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (newDate) {
            setCreateForm({
                ...createForm,
                temp_end_date: newDate,
                main_start_date: (!createForm.main_start_date || createForm.main_start_date === createForm.temp_end_date)
                    ? newDate
                    : createForm.main_start_date,
            });
        } else {
            setCreateForm({ ...createForm, temp_end_date: '' });
        }
    };

    const handleCreateTempStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        if (!newDate) {
            setCreateForm({ ...createForm, temp_start_date: '' });
            return;
        }

        const proposedEnd = addMonths(newDate, 2);
        const clamped = (createForm.contract_end_date && proposedEnd && new Date(proposedEnd) > new Date(createForm.contract_end_date))
            ? createForm.contract_end_date
            : proposedEnd || '';

        setCreateForm({ ...createForm, temp_start_date: newDate, temp_end_date: clamped });
    };

    const moveCreateMainToTemp = () => {
        if (!createForm.main_room_id) return;
        setCreateForm({
            ...createForm,
            has_temp_room: true,
            temp_room_id: createForm.main_room_id,
            temp_start_date: createForm.temp_start_date || createForm.actual_check_in_date || createForm.main_start_date || '',
            temp_end_date: createForm.temp_end_date || createForm.main_end_date || createForm.contract_end_date || '',
            main_room_id: '',
            main_start_date: '',
            main_end_date: '',
        });
    };

    const moveEditMainToTemp = () => {
        if (!editForm || !editForm.main_room_id) return;
        setEditForm({
            ...editForm,
            has_temp_room: true,
            temp_room_id: editForm.main_room_id,
            temp_start_date: editForm.temp_start_date || editForm.actual_check_in_date || editForm.main_start_date || '',
            temp_end_date: editForm.temp_end_date || editForm.main_end_date || editForm.contract_end_date || '',
            main_room_id: '',
            main_start_date: '',
            main_end_date: '',
        });
    };

    const handleRedirectToMoveAllocate = async () => {
        if (!editForm || !editForm.move_start_date || !editForm.id) return;
        
        setIsEditModalOpen(false);
        const moveStart = editForm.move_start_date || '';
        const moveEnd = editForm.move_end_date || editForm.contract_end_date || '';
        window.location.href = `/allocate/move?move=true&contract_id=${editForm.id}&move_start=${moveStart}&move_end=${moveEnd}`;
    };

    const moveCreateTempToMain = () => {
        if (!createForm.temp_room_id) return;
        setCreateForm({
            ...createForm,
            has_temp_room: false,
            main_room_id: createForm.temp_room_id,
            main_start_date: createForm.temp_start_date || createForm.actual_check_in_date || createForm.contract_start_date || '',
            main_end_date: createForm.temp_end_date || createForm.main_end_date || createForm.contract_end_date || '',
            temp_room_id: '',
            temp_start_date: '',
            temp_end_date: '',
        });
    };

    const moveEditTempToMain = () => {
        if (!editForm || !editForm.temp_room_id) return;
        setEditForm({
            ...editForm,
            has_temp_room: false,
            main_room_id: editForm.temp_room_id,
            main_start_date: editForm.temp_start_date || editForm.actual_check_in_date || editForm.contract_start_date || '',
            main_end_date: editForm.temp_end_date || editForm.main_end_date || editForm.contract_end_date || '',
            temp_room_id: null,
            temp_start_date: null,
            temp_end_date: null,
        });
    };

    const normalizeDate = (d?: string | null) => (d && d !== '') ? d : null;

    const handleSaveEdit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (editForm.has_temp_room && !editForm.temp_room_id) {
            alert('❌ กรุณาเลือกห้องชั่วคราว');
            return;
        }
        if (editForm.has_temp_room && (!editForm.temp_start_date || !editForm.temp_end_date)) {
            alert('❌ กรุณาระบุวันที่เริ่มต้นและวันย้ายออกของห้องชั่วคราว');
            return;
        }
        if (editForm.has_temp_room && new Date(editForm.temp_start_date) > new Date(editForm.temp_end_date)) {
            alert('❌ วันที่เริ่มต้นห้องชั่วคราวต้องไม่เกินวันที่ย้ายออก');
            return;
        }
        if (editForm.move_start_date && editForm.move_end_date && new Date(editForm.move_start_date) > new Date(editForm.move_end_date)) {
            alert('❌ วันที่เริ่มย้ายต้องไม่เกินวันที่ย้ายออก');
            return;
        }
        if (editForm.main_start_date && editForm.main_end_date && new Date(editForm.main_start_date) > new Date(editForm.main_end_date)) {
            alert('❌ วันเริ่มและสิ้นสุดของห้องหลักต้องถูกต้อง');
            return;
        }
        // if (editForm.actual_check_in_date && editForm.contract_start_date && new Date(editForm.actual_check_in_date) > new Date(editForm.contract_start_date)) {
        //     alert('❌ วันเข้าพักก่อนเริ่มสัญญาต้องไม่เกินวันเริ่มสัญญา');
        //     return;
        // }

        // Ensure main_end_date and temp_end_date do not exceed contract_end_date
        if (editForm.contract_end_date && editForm.main_end_date && new Date(editForm.main_end_date) > new Date(editForm.contract_end_date)) {
            alert('❌ วันสิ้นสุดของห้องหลักต้องไม่เกินวันสิ้นสุดสัญญา');
            return;
        }
        if (editForm.has_temp_room && editForm.contract_end_date && editForm.temp_end_date && new Date(editForm.temp_end_date) > new Date(editForm.contract_end_date)) {
            alert('❌ วันที่ย้ายออกของห้องชั่วคราวต้องไม่เกินวันสิ้นสุดสัญญา');
            return;
        }

        // Re-check availability to avoid race conditions / inconsistent selections
        try {
            // main room
            if (editForm.main_room_id) {
                const mainStart = editForm.main_start_date || editForm.contract_start_date;
                const mainEnd = editForm.main_end_date || editForm.contract_end_date;
                if (!isRoomAvailable(contracts, intentions, editForm.main_room_id, mainStart, mainEnd, editForm.id)) {
                    alert('❌ ห้องหลักที่เลือกไม่ว่างในช่วงที่ระบุ');
                    return;
                }
            }

            // temp room
            if (editForm.has_temp_room && editForm.temp_room_id) {
                if (!isRoomAvailable(contracts, intentions, editForm.temp_room_id, editForm.temp_start_date, editForm.temp_end_date, editForm.id)) {
                    alert('❌ ห้องชั่วคราวที่เลือกไม่ว่างในช่วงที่ระบุ');
                    return;
                }
            }

            // move-to room
            if (editForm.move_to_room_id) {
                if (!isRoomAvailable(contracts, intentions, editForm.move_to_room_id, editForm.move_start_date, editForm.move_end_date, editForm.id)) {
                    alert('❌ ห้องย้ายที่เลือกไม่ว่างในช่วงที่ระบุ');
                    return;
                }
            }
        } catch (e) {
            console.warn('Availability re-check failed', e);
        }

        // Ensure contract still has at least one room (main, temp, or move-to)
        const hasMain = !!editForm.main_room_id;
        const hasTemp = !!(editForm.has_temp_room && editForm.temp_room_id);
        const hasMove = !!editForm.move_to_room_id;
        if (!hasMain && !hasTemp && !hasMove) {
            alert('❌ สัญญาต้องมีอย่างน้อยหนึ่งห้อง: ห้องหลัก, ห้องชั่วคราว หรือ ห้องย้าย');
            return;
        }
        const updatePayload = {
            tenant_name: editForm.tenant_name,
            status: editForm.status,
            contract_start_date: normalizeDate(editForm.contract_start_date),
            contract_end_date: normalizeDate(editForm.contract_end_date),
            actual_check_in_date: normalizeDate(editForm.actual_check_in_date || editForm.contract_start_date),
            main_room_id: editForm.main_room_id || null,
            main_start_date: normalizeDate(editForm.main_start_date),
            main_end_date: normalizeDate(editForm.main_end_date),
            temp_room_id: editForm.has_temp_room ? (editForm.temp_room_id || null) : null,
            temp_start_date: editForm.has_temp_room ? normalizeDate(editForm.temp_start_date) : null,
            temp_end_date: editForm.has_temp_room ? normalizeDate(editForm.temp_end_date) : null,
            move_to_room_id: editForm.move_to_room_id || null,
            move_start_date: normalizeDate(editForm.move_start_date),
            move_end_date: normalizeDate(editForm.move_end_date),
            bed_size: editForm.bed_size || null,
        };

        const { error } = await supabase
            .from('contracts')
            .update(updatePayload)
            .eq('id', editForm.id);

        if (error) {
            alert('เกิดข้อผิดพลาด: ' + error.message);
        } else {
            await logAudit(profile, 'contracts', 'update', editForm.id, 'แก้ไขสัญญาเช่า', describeChanges(updatePayload));

            // -----------------------------------------------------------
            // 🌟 แก้ไขโค้ดส่วนนี้ใน handleSaveEdit: จัดการ Waitlist อัตโนมัติ
            // -----------------------------------------------------------
            if (!updatePayload.main_room_id) {
                const oldContract = contracts.find(c => c.id === editForm.id);
                const originalRoom = rooms.find(r => r.id === oldContract?.main_room_id);
                await ensureWaitlistForUnassignedContract({
                    tenantName: editForm.tenant_name,
                    waitlistId: editForm.waitlist_id,
                    contractData: editForm,
                    originalRoom,
                    specialRequest: 'ย้ายมาจากสัญญาที่ถูกลบห้องหลักออก',
                    allocationNote: `สร้างอัตโนมัติเนื่องจากถูกลบห้องหลักออก (ห้องเดิม: ${originalRoom?.room_number || '-'})`,
                });
            }
            // -----------------------------------------------------------

            // Sync renewal_intentions.room_id when main/temp/move room changed or cleared
            try {
                const desiredRoomId = updatePayload.main_room_id || updatePayload.temp_room_id || updatePayload.move_to_room_id || null;
                const { data: existing, error: fetchErr } = await supabase.from('renewal_intentions').select('*').eq('contract_id', editForm.id).limit(1);
                if (fetchErr) {
                    console.warn('Failed to fetch renewal_intention for contract', editForm.id, fetchErr.message);
                } else if (existing && existing.length > 0) {
                    const intentRec = existing[0];
                    if ((intentRec.room_id || null) !== (desiredRoomId || null)) {
                        const { error: updErr } = await supabase.from('renewal_intentions').update({ room_id: desiredRoomId, updated_at: new Date().toISOString() }).eq('id', intentRec.id);
                        if (updErr) {
                            console.warn('Failed to update renewal_intention.room_id', updErr.message);
                        } else {
                            await logAudit(profile, 'renewal_intentions', 'update', intentRec.id, 'อัปเดต room_id (หลังแก้ไขสัญญา)', describeChanges({ room_id: desiredRoomId }));
                        }
                    }
                }
            } catch (e) {
                console.warn('Failed to sync renewal_intention after contract edit', e);
            }

            setIsEditModalOpen(false);
            fetchData();
        }
    };

    const handleCreateContract = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!createForm.tenant_name.trim()) {
            alert('❌ กรุณาระบุชื่อผู้เช่า');
            return;
        }
        if (!createForm.main_room_id) {
            alert('❌ กรุณาเลือกห้องพักหลัก');
            return;
        }
        if (!createForm.contract_start_date) {
            alert('❌ กรุณาระบุวันเริ่มต้นสัญญา');
            return;
        }
        if (!createForm.contract_end_date) {
            alert('❌ กรุณาระบุวันสิ้นสุดสัญญา');
            return;
        }
        if (!isValidDateRange(createForm.contract_start_date, createForm.contract_end_date)) {
            alert('❌ วันเริ่มต้นสัญญาต้องไม่มากกว่าวันสิ้นสุดสัญญา');
            return;
        }
        if (!createForm.contract_start_date.endsWith('-01')) {
            alert('❌ วันเริ่มต้นสัญญาต้องเป็นวันที่ 1 ของเดือน');
            return;
        }
        if (!isShortTermContract) {
            const expectedEnd = addDays(addYears(createForm.contract_start_date, 1), -1);
            if (createForm.contract_end_date !== expectedEnd) {
                alert('❌ สัญญาต้องมีระยะเวลา 1 ปี');
                return;
            }
        }
        const effectiveMainStart = createForm.main_start_date || createForm.contract_start_date;
        const effectiveMainEnd = createForm.main_end_date || createForm.contract_end_date;
        if (!isValidDateRange(effectiveMainStart, effectiveMainEnd)) {
            alert('❌ วันเริ่มต้นและวันสิ้นสุดของห้องหลักต้องถูกต้อง');
            return;
        }
        if (createForm.actual_check_in_date && createForm.contract_start_date && new Date(createForm.actual_check_in_date) > new Date(createForm.contract_start_date)) {
            alert('❌ วันเข้าพักก่อนเริ่มสัญญาต้องไม่เกินวันเริ่มสัญญา');
            return;
        }
        if (createForm.has_temp_room && !createForm.temp_room_id) {
            alert('❌ กรุณาเลือกห้องชั่วคราว');
            return;
        }
        if (createForm.has_temp_room && (!createForm.temp_start_date || !createForm.temp_end_date)) {
            alert('❌ กรุณาระบุวันที่เริ่มต้นและวันที่ย้ายออกของห้องชั่วคราว');
            return;
        }
        if (createForm.has_temp_room && new Date(createForm.temp_start_date) > new Date(createForm.temp_end_date)) {
            alert('❌ วันที่เริ่มต้นห้องชั่วคราวต้องไม่เกินวันที่ย้ายออก');
            return;
        }
        if (createForm.has_temp_room && createForm.temp_room_id === createForm.main_room_id) {
            alert('❌ ห้องชั่วคราวต้องไม่ซ้ำกับห้องหลัก');
            return;
        }

        const isRenewal = Boolean(createForm.parent_contract_id);
        const lockedMainRooms = isRenewal
            ? new Set<string>()
            : computeLockedRooms(contracts, intentions, effectiveMainStart, effectiveMainEnd, null);
        if (
            !isRoomAvailable(
                contracts,
                intentions,
                createForm.main_room_id,
                effectiveMainStart,
                effectiveMainEnd,
                createForm.parent_contract_id || undefined
            ) ||
            lockedMainRooms.has(createForm.main_room_id)
        ) {
            alert('❌ ห้องหลักที่เลือกไม่ว่างในช่วงเวลาที่ระบุ');
            return;
        }

        if (createForm.has_temp_room && createForm.temp_room_id) {
            const lockedTempRooms = computeLockedRooms(contracts, intentions, createForm.temp_start_date, createForm.temp_end_date, null);
            if (
                !isRoomAvailable(contracts, intentions, createForm.temp_room_id, createForm.temp_start_date, createForm.temp_end_date) ||
                lockedTempRooms.has(createForm.temp_room_id)
            ) {
                alert('❌ ห้องชั่วคราวที่เลือกไม่ว่างในช่วงเวลาที่ระบุ');
                return;
            }
        }

        const effectiveCheckIn = normalizeDate(createForm.actual_check_in_date || createForm.contract_start_date);
        const todayStr = formatDateInput(new Date());
        const computedStatus = (effectiveCheckIn && effectiveCheckIn > todayStr) ? 'upcoming' : 'active';

        const payload: any = {
            tenant_name: createForm.tenant_name.trim(),
            actual_check_in_date: effectiveCheckIn,
            contract_start_date: normalizeDate(createForm.contract_start_date),
            contract_end_date: normalizeDate(createForm.contract_end_date),
            main_room_id: createForm.main_room_id || null,
            main_start_date: normalizeDate(effectiveMainStart),
            main_end_date: normalizeDate(effectiveMainEnd),
            monthly_rent: createForm.monthly_rent ? Number(createForm.monthly_rent) : null,
            status: computedStatus,
            parent_contract_id: createForm.parent_contract_id || null,
            temp_room_id: createForm.has_temp_room ? (createForm.temp_room_id || null) : null,
            temp_start_date: createForm.has_temp_room ? normalizeDate(createForm.temp_start_date) : null,
            temp_end_date: createForm.has_temp_room ? normalizeDate(createForm.temp_end_date) : null,
            bed_size: createForm.bed_size || '3.5 ฟุต',
        };

        const { data, error } = await supabase.from('contracts').insert([payload]).select('id');

        if (error) {
            alert('เกิดข้อผิดพลาด: ' + error.message);
        } else {
            const newId = data?.[0]?.id ?? null;
            if (newId) {
                await logAudit(profile, 'contracts', 'create', newId, 'สร้างสัญญาเช่าใหม่', payload);

                const today = new Date();
                const surveyMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
                const intentPayload = {
                    contract_id: newId,
                    room_id: payload.main_room_id || payload.temp_room_id || payload.move_to_room_id || null,
                    tenant_name: payload.tenant_name,
                    intention: 'not_asked',
                    survey_month: surveyMonth,
                    note: '',
                };
                const { error: intentError } = await supabase.from('renewal_intentions').insert([intentPayload]);
                if (intentError) {
                    console.warn('Failed to create default renewal intention for new contract', intentError.message);
                }
            }
            setIsCreateModalOpen(false);
            setIsShortTermContract(false);
            setRoomFilters({
                building: '',
                floor: '',
                room_type: '',
                kitchen: '',
                view: '',
                search: '',
            });
            setCreateForm({
                tenant_name: '',
                actual_check_in_date: '',
                contract_start_date: '',
                contract_end_date: '',
                main_room_id: '',
                main_start_date: '',
                main_end_date: '',
                has_temp_room: false,
                temp_room_id: '',
                temp_start_date: '',
                temp_end_date: '',
                status: 'active',
                monthly_rent: '',
                parent_contract_id: null,
                bed_size: '3.5 ฟุต',
            });
            fetchData();
            if (payload.parent_contract_id) {
                try {
                    const parentId = payload.parent_contract_id;
                    const { data: existing } = await supabase.from('renewal_intentions').select('*').eq('contract_id', parentId).limit(1);
                    const today = new Date();
                    const surveyMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;

                    if (existing && existing.length > 0) {
                        const upd = { intention: 'renew', note: existing[0].note ?? '', updated_at: new Date().toISOString() };
                        const { error: upErr } = await supabase.from('renewal_intentions').update(upd).eq('id', existing[0].id);
                        if (!upErr) await logAudit(profile, 'renewal_intentions', 'update', existing[0].id, 'อัปเดตความตั้งใจต่อสัญญาเป็น renew (หลังสร้างสัญญาใหม่)', describeChanges(upd));
                    } else {
                        const rec = { contract_id: parentId, room_id: null, tenant_name: payload.tenant_name, intention: 'renew', survey_month: surveyMonth, note: '' };
                        const { data: ins, error: insErr } = await supabase.from('renewal_intentions').insert([rec]).select('id');
                        const newIntId = ins?.[0]?.id ?? null;
                        if (!insErr && newIntId) await logAudit(profile, 'renewal_intentions', 'create', newIntId, 'เพิ่มความตั้งใจต่อสัญญาเป็น renew (หลังสร้างสัญญาใหม่)', rec);
                    }

                    const { data: iData } = await supabase.from('renewal_intentions').select('*');
                    if (iData) setIntentions(iData);
                } catch (e) {
                    console.warn('Failed to upsert renewal intention after create', e);
                }
            }
        }
    };

    const formatDateTH = (dateStr: string) => {
        if (!dateStr || dateStr === '2000-01-01' || dateStr === '2099-12-31') return null;
        return new Intl.DateTimeFormat('th-TH-u-ca-buddhist', {
            day: 'numeric', month: 'short', year: 'numeric'
        }).format(new Date(dateStr));
    };

    const getStatusBadge = (status: string) => {
        switch (status) {
            case 'active':
                return <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70">Active</span>;
            case 'completed':
                return <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200/70">Completed</span>;
            case 'upcoming':
                return <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-sky-50 text-sky-700 border border-sky-200/70">Upcoming</span>;
            case 'cancelled':
                return <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-red-700 border border-red-200/70">Cancelled</span>;
            default:
                return <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200/70">{status}</span>;
        }
    };

    const getIntentionBadge = (contractId: string) => {
        const intentionObj = intentions.find(i => i.contract_id === contractId);
        if (!intentionObj) return null;

        const config: any = {
            not_asked: {
                label: 'ยังไม่สอบถาม', color: 'text-slate-700', bg: 'bg-slate-50', border: 'border-slate-300',
                icon: <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            },
            pending: {
                label: 'รอตอบกลับ', color: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-300',
                icon: <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            },
            renew: {
                label: 'ต่อสัญญาห้องเดิม', color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-300',
                icon: <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            },
            renew_no_room: {
                label: 'ต่อสัญญาไม่ระบุห้อง', color: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-300',
                icon: <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
            },
            not_renew: {
                label: 'ไม่ต่อสัญญา', color: 'text-red-700', bg: 'bg-red-50', border: 'border-red-300',
                icon: <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
            },
        };

        const cfg = config[intentionObj.intention];
        if (!cfg) return null;

        return (
            <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md border ${cfg.bg} ${cfg.color} ${cfg.border}`}>
                {cfg.icon} {cfg.label}
            </span>
        );
    };

    const inputCls = "w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors font-medium";
    const labelCls = "block text-xs font-medium text-slate-600 mb-1.5";
    const isRenewalMode = Boolean(createForm.parent_contract_id);
    const renewalRoom = rooms.find((r: any) => r.id === createForm.main_room_id);

    const renderCreateTempRoomSelector = () => {
        if (!createForm.temp_start_date || !createForm.temp_end_date) {
            return (
                <div className="rounded-2xl bg-white border border-slate-200 p-6 text-slate-600 text-sm font-medium">
                    กรุณาระบุวันที่เริ่มเข้าพักและวันที่ย้ายออกของห้องชั่วคราว
                </div>
            );
        }

        const start = createForm.temp_start_date;
        const end = createForm.temp_end_date;
        const customerPref = waitlists.find(w => w.name === createForm.tenant_name) || {};
        const isMatch = (prefVal: any, roomVal: any) => {
            if (!prefVal || prefVal === 'ไม่ระบุ' || prefVal === '-') return true;
            return prefVal === roomVal;
        };
        const lockedRooms = computeLockedRooms(contracts, intentions, start, end, null);
        const availableRooms = rooms.filter(r => r.id !== createForm.main_room_id && isRoomAvailable(contracts, intentions, r.id, start, end) && applyRoomFilters(r) && !lockedRooms.has(r.id));
        const perfectMatchRooms = availableRooms.filter(r =>
            isMatch(customerPref.room_type, r.room_type) &&
            isMatch(customerPref.kitchen_type, r.kitchen_type) &&
            isMatch(customerPref.view_preference, r.view_direction)
        );
        const otherRooms = availableRooms.filter(r => !perfectMatchRooms.includes(r));

        if (availableRooms.length === 0) {
            return (
                <div className="flex items-center gap-3 bg-red-50 border border-red-200/60 rounded-2xl px-4 py-4 text-sm text-red-600 font-bold">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    ไม่มีห้องชั่วคราวว่างในช่วงนี้
                </div>
            );
        }

        const RoomCard = ({ room, isMatchRoom }: { room: any; isMatchRoom: boolean }) => {
            const isSelected = createForm.temp_room_id === room.id;
            const fw = getRoomFreeWindow(contracts, room.id, start, end);
            const fmtDate = (d: string) => formatDateTH(d);

            return (
                <button
                    type="button"
                    onClick={() => {
                        const togglingOff = createForm.temp_room_id === room.id;
                        if (togglingOff) {
                            setCreateForm({ ...createForm, temp_room_id: '' });
                        } else {
                            let nextTempEnd = createForm.temp_end_date;
                            if (!nextTempEnd) {
                                const tempStart = createForm.temp_start_date || createForm.actual_check_in_date || createForm.main_start_date || createForm.contract_start_date || '';
                                const defaultEnd = tempStart ? addMonths(tempStart, 2) : '';
                                nextTempEnd = (createForm.contract_end_date && defaultEnd && new Date(defaultEnd) > new Date(createForm.contract_end_date)) ? createForm.contract_end_date : defaultEnd;
                            }
                            setCreateForm({ ...createForm, temp_room_id: room.id, temp_end_date: nextTempEnd });
                        }
                    }}
                    className={`relative text-left rounded-xl p-3.5 border transition-colors w-full cursor-pointer ${isSelected
                        ? 'border-[#0A2647] bg-slate-50 ring-2 ring-[#0A2647]/15 dark:border-[#e8d8c3]/40 dark:bg-white/10'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                        }`}
                >
                    {isMatchRoom && (
                        <span className="absolute top-2.5 right-2.5 text-amber-500" title="ตรงสเปก">
                            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>
                        </span>
                    )}
                    <p className="text-sm font-semibold mb-1.5 text-slate-900">
                        ห้อง {room.room_number}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                        {room.room_type && (
                            <span className="text-xs px-2 py-0.5 rounded-md font-medium bg-slate-100 text-slate-700 border border-slate-200/70">
                                {room.room_type}
                            </span>
                        )}
                        {room.view_direction && (
                            <span className="text-xs px-2 py-0.5 rounded-md font-medium bg-slate-100 text-slate-700 border border-slate-200/70">
                                วิว{room.view_direction}
                            </span>
                        )}
                        {room.kitchen_type && (
                            <span className="text-xs px-2 py-0.5 rounded-md font-medium bg-slate-100 text-slate-700 border border-slate-200/70">
                                ครัว{room.kitchen_type}
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-1 text-xs font-medium text-emerald-700 tabular-nums">
                        <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
                        </svg>
                        ว่าง: {fmtDate(fw.start) ?? 'ตั้งแต่ต้น'} — {fmtDate(fw.end) ?? 'ไม่มีกำหนด'}
                    </div>
                </button>
            );
        };

        return (
            <div className="space-y-4">
                {/* ตัวกรองสำหรับห้องชั่วคราว */}
                <div className="grid grid-cols-3 gap-2.5 bg-amber-50/50 p-3 rounded-xl border border-amber-200/50">
                    <div>
                        <label className="block text-xs font-medium text-amber-900 mb-1">ประเภทห้อง</label>
                        <select
                            className="w-full bg-white border border-amber-200 rounded-lg p-2 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-amber-400/25"
                            value={roomFilters.room_type}
                            onChange={(e) => setRoomFilters({ ...roomFilters, room_type: e.target.value })}
                        >
                            <option value="">ทุกประเภท</option>
                            {roomTypeOptions.map((value) => (
                                <option key={value} value={value}>{value}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-amber-900 mb-1">ประเภทครัว</label>
                        <select
                            className="w-full bg-white border border-amber-200 rounded-lg p-2 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-amber-400/25"
                            value={roomFilters.kitchen}
                            onChange={(e) => setRoomFilters({ ...roomFilters, kitchen: e.target.value })}
                        >
                            <option value="">ทุกประเภท</option>
                            {kitchenOptions.map((value) => (
                                <option key={value} value={value}>{value}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-amber-900 mb-1">วิว</label>
                        <select
                            className="w-full bg-white border border-amber-200 rounded-lg p-2 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-amber-400/25"
                            value={roomFilters.view}
                            onChange={(e) => setRoomFilters({ ...roomFilters, view: e.target.value })}
                        >
                            <option value="">ทุกวิว</option>
                            {viewOptions.map((value) => (
                                <option key={value} value={value}>{value}</option>
                            ))}
                        </select>
                    </div>
                </div>

                <div className="flex items-center justify-between text-xs font-medium text-slate-600 tabular-nums">
                    <span>ห้องชั่วคราวว่าง <span className="text-slate-900 font-semibold">{availableRooms.length}</span> ห้อง</span>
                    {perfectMatchRooms.length > 0 && (
                        <span className="bg-amber-50 text-amber-800 border border-amber-200/70 px-2.5 py-0.5 rounded-md text-xs font-medium">
                            ตรงสเปก {perfectMatchRooms.length} ห้อง
                        </span>
                    )}
                </div>
                {perfectMatchRooms.length > 0 && (
                    <div>
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5">
                            {perfectMatchRooms.map(r => <RoomCard key={r.id} room={r} isMatchRoom={true} />)}
                        </div>
                    </div>
                )}
                {otherRooms.length > 0 && (
                    <div>
                        <p className="text-xs font-medium text-slate-500 mb-2">ห้องว่างอื่นๆ</p>
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5">
                            {otherRooms.map(r => <RoomCard key={r.id} room={r} isMatchRoom={false} />)}
                        </div>
                    </div>
                )}
                {createForm.temp_room_id && (() => {
                    const room = rooms.find(r => r.id === createForm.temp_room_id);
                    return room ? (
                        <div className="flex items-center gap-3 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
                            <div className="w-8 h-8 bg-[#0A2647] rounded-lg flex items-center justify-center text-white shrink-0">
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z" /></svg>
                            </div>
                            <div>
                                <p className="text-sm font-semibold text-slate-900">ห้อง {room.room_number} — เลือกแล้ว</p>
                                <p className="text-xs text-slate-600">
                                    {[room.room_type, room.view_direction ? `วิว${room.view_direction}` : null, room.kitchen_type ? `ครัว${room.kitchen_type}` : null].filter(Boolean).join(' · ')}
                                </p>
                            </div>
                        </div>
                    ) : null;
                })()}
            </div>
        );
    };

    return (
        <div className="min-h-full flex flex-col">
            <div className="flex-1 p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-semibold text-[#0A2647] tracking-tight">ระบบจัดการการจองห้องพัก</h1>
                        <p className="text-sm text-slate-500 mt-1">บริหารจัดการสัญญาเช่า สัญญาหลัก และการจัดสรรห้องพักชั่วคราว</p>
                    </div>
                    {isEditable && (
                        <button
                            onClick={() => setIsCreateModalOpen(true)}
                            className="self-start sm:self-auto flex items-center gap-2 px-4 py-2.5 bg-[#0A2647] hover:bg-[#133863] text-white rounded-lg text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                            </svg>
                            สร้างการจองใหม่
                        </button>
                    )}
                </div>

                {/* Stats Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex items-center gap-4">
                        <div className="w-11 h-11 bg-slate-100 text-[#0A2647] border border-slate-200/70 rounded-xl flex items-center justify-center shrink-0">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" /></svg>
                        </div>
                        <div>
                            <p className="text-xs font-medium text-slate-500">สัญญาที่กรองแล้ว</p>
                            <p className="text-2xl font-semibold text-[#0A2647] tabular-nums mt-0.5">{filteredContracts.length} <span className="text-sm font-normal text-slate-500">รายการ</span></p>
                        </div>
                    </div>
                    <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex items-center gap-4">
                        <div className="w-11 h-11 bg-emerald-50 text-emerald-700 border border-emerald-200/70 rounded-xl flex items-center justify-center shrink-0">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
                        </div>
                        <div>
                            <p className="text-xs font-medium text-slate-500">สัญญา Active</p>
                            <p className="text-2xl font-semibold text-[#0A2647] tabular-nums mt-0.5">{filteredContracts.filter(c => getDisplayStatus(c) === 'active').length} <span className="text-sm font-normal text-slate-500">รายการ</span></p>
                        </div>
                    </div>
                    <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setShowNeedsActionFilter(prev => !prev)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShowNeedsActionFilter(prev => !prev); } }}
                        className={`bg-white rounded-2xl p-5 shadow-xs flex items-center gap-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30 ${showNeedsActionFilter ? 'border border-[#0A2647] bg-slate-50/80 ring-2 ring-[#0A2647]/15' : 'border border-slate-200/80 hover:bg-slate-50/60'}`}
                    >
                        <div className="w-11 h-11 bg-amber-50 text-amber-700 border border-amber-200/70 rounded-xl flex items-center justify-center shrink-0">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
                        </div>
                        <div>
                            <p className="text-xs font-medium text-slate-500">ต้องดำเนินการ</p>
                            <p className="text-2xl font-semibold text-[#0A2647] tabular-nums mt-0.5">
                                {filteredContracts.filter(c => !c.main_room_id && c.status !== 'cancelled').length}{' '}
                                <span className="text-sm font-normal text-slate-500">รายการ</span>
                            </p>
                        </div>
                    </div>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                        <div className="flex items-center gap-2">
                            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" /></svg>
                            <h2 className="text-sm font-semibold text-[#0A2647]">ตัวกรองข้อมูลสัญญา</h2>
                        </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                        <div>
                            <label className={labelCls}>ตึก</label>
                            <select
                                className={inputCls}
                                value={listFilters.building}
                                onChange={(e) => setListFilters({ ...listFilters, building: e.target.value })}
                            >
                                <option value="">ทุกตึก</option>
                                {buildingOptions.map((value) => (
                                    <option key={value} value={value}>{value}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>ประเภทห้อง</label>
                            <select
                                className={inputCls}
                                value={listFilters.room_type}
                                onChange={(e) => setListFilters({ ...listFilters, room_type: e.target.value })}
                            >
                                <option value="">ทุกประเภทห้อง</option>
                                {roomTypeOptions.map((value) => (
                                    <option key={value} value={value}>{value}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>ครัว</label>
                            <select
                                className={inputCls}
                                value={listFilters.kitchen}
                                onChange={(e) => setListFilters({ ...listFilters, kitchen: e.target.value })}
                            >
                                <option value="">ทุกประเภทครัว</option>
                                {kitchenOptions.map((value) => (
                                    <option key={value} value={value}>{value}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>ทิศ (View)</label>
                            <select
                                className={inputCls}
                                value={listFilters.view}
                                onChange={(e) => setListFilters({ ...listFilters, view: e.target.value })}
                            >
                                <option value="">ทุกทิศ</option>
                                {viewOptions.map((value) => (
                                    <option key={value} value={value}>{value}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>สถานะสัญญา</label>
                            <select
                                className={inputCls}
                                value={listFilters.status}
                                onChange={(e) => setListFilters({ ...listFilters, status: e.target.value })}
                            >
                                <option value="">ทุกสถานะ</option>
                                <option value="active">เฉพาะ Active</option>
                                <option value="active_upcoming">Active และ Upcoming</option>
                                <option value="upcoming">เฉพาะ Upcoming</option>
                                <option value="completed">เฉพาะ Completed</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>ค้นหา</label>
                            <input
                                type="text"
                                className={inputCls}
                                placeholder="ชื่อผู้เช่า หรือเลขห้อง"
                                value={listFilters.search}
                                onChange={(e) => setListFilters({ ...listFilters, search: e.target.value })}
                            />
                        </div>
                    </div>
                </div>

                {/* Main List */}
                {loading ? (
                    <div className="min-h-[40vh] flex items-center justify-center">
                        <div className="w-8 h-8 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-4">
                        {filteredContracts.map((contract) => {
                            const needsTempRoom = contract.actual_check_in_date &&
                                contract.main_start_date &&
                                new Date(contract.actual_check_in_date) < new Date(contract.main_start_date) &&
                                !contract.temp_room_id;
                            const missingMainRoom = !contract.main_room_id;

                            const getDate = (d: any) => d ? new Date(d) : null;
                            const today = new Date();
                            const inRange = (s: any, e: any) => {
                                const ss = getDate(s);
                                const ee = getDate(e);
                                return ss && ee && ss <= today && today <= ee;
                            };
                            const displayStatus = getDisplayStatus(contract);
                            const currentRoomId = (() => {
                                if (contract.temp_room_id && inRange(contract.temp_start_date, contract.temp_end_date)) return contract.temp_room_id;
                                if (contract.move_to_room_id && inRange(contract.move_start_date, contract.move_end_date)) return contract.move_to_room_id;
                                if (contract.main_room_id && inRange(contract.main_start_date, contract.main_end_date)) return contract.main_room_id;
                                return contract.main_room_id || contract.temp_room_id || contract.move_to_room_id || null;
                            })();

                            return (
                                <div
                                    key={contract.id}
                                    className={`bg-white rounded-2xl p-5 flex flex-col lg:flex-row gap-5 shadow-xs hover:border-slate-300/80 border border-slate-200/80 transition-colors duration-150 ${contract.status === 'cancelled' ? 'opacity-60' : ''}`}
                                >
                                    {/* Room Number Box */}
                                    <button
                                        type="button"
                                        onClick={() => currentRoomId && handleRoomClick(currentRoomId)}
                                        disabled={!currentRoomId}
                                        className={`w-14 h-14 rounded-xl bg-slate-100 border border-slate-200/70 text-[#0A2647] flex items-center justify-center shrink-0 font-semibold text-lg tabular-nums transition-colors ${currentRoomId ? 'hover:bg-[#0A2647] hover:text-white hover:border-[#0A2647] cursor-pointer' : 'cursor-default'}`}
                                    >
                                        {currentRoomId ? getonlyRoomNumber(currentRoomId) : '-'}
                                    </button>

                                    {/* Middle Content Wrapper */}
                                    <div className="flex-1 min-w-0 flex flex-col md:flex-row gap-5 items-start md:items-center">
                                        {/* Tenant Info */}
                                        <div className="md:w-1/3 shrink-0">
                                            <h3 className="text-base font-semibold text-slate-900 truncate" title={contract.tenant_name}>
                                                {contract.tenant_name}
                                            </h3>
                                            <div className="text-xs font-medium text-slate-500 mt-1 flex items-center gap-1.5 tabular-nums">
                                                <svg className="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" /></svg>
                                                <span>{contract.contract_start_date ? formatDateTH(contract.contract_start_date) : '-'}</span>
                                                <span className="text-slate-300">•</span>
                                                <span>{contract.contract_end_date ? formatDateTH(contract.contract_end_date) : '-'}</span>
                                            </div>
                                            <div className="mt-2.5 flex items-center flex-wrap gap-1.5">
                                                {getStatusBadge(displayStatus)}
                                                {getIntentionBadge(contract.id)}
                                                {contract.bed_size && (
                                                    <span className="inline-flex items-center bg-slate-100 text-slate-700 border border-slate-200/70 text-xs font-medium px-2.5 py-1 rounded-md">
                                                        เตียง {contract.bed_size}
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {/* Room Assignments Grid */}
                                        <div className="md:w-2/3 min-w-0 flex flex-col gap-2.5">
                                            {/* Action Alerts */}
                                            {(needsTempRoom || missingMainRoom) && (
                                                <div className="flex flex-wrap gap-2">
                                                    {needsTempRoom && (
                                                        <span className="bg-red-50 text-red-700 border border-red-200/70 text-xs px-2.5 py-1 rounded-md font-medium flex items-center gap-1.5">
                                                            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" /></svg>
                                                            ต้องระบุห้องชั่วคราว
                                                        </span>
                                                    )}
                                                    {missingMainRoom && (
                                                        <span className="bg-amber-50 text-amber-800 border border-amber-200/70 text-xs px-2.5 py-1 rounded-md font-medium flex items-center gap-1.5">
                                                            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" /></svg>
                                                            ยังไม่ระบุห้องหลัก
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            <div className="flex flex-row flex-nowrap gap-3 text-sm overflow-x-auto pb-1 min-w-0 scrollbar-hide">
                                                {contract.temp_room_id && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRoomClick(contract.temp_room_id)}
                                                        className="shrink-0 w-[164px] rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 p-3 flex flex-col justify-between text-left hover:bg-amber-100/50 dark:hover:bg-amber-900/30 transition-colors cursor-pointer"
                                                    >
                                                        <div>
                                                            <div className="text-xs font-medium text-amber-800 dark:text-amber-400 mb-0.5 flex items-center gap-1">
                                                                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
                                                                ห้องชั่วคราว
                                                            </div>
                                                            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">{getRoomNumber(contract.temp_room_id)}</div>
                                                        </div>
                                                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 truncate tabular-nums">
                                                            {formatDateTH(contract.temp_start_date) || '-'} - {formatDateTH(contract.temp_end_date) || '-'}
                                                        </div>
                                                    </button>
                                                )}

                                                {contract.main_room_id ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRoomClick(contract.main_room_id)}
                                                        className="shrink-0 w-[164px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/30 p-3 flex flex-col justify-between text-left hover:bg-slate-100 dark:hover:bg-slate-800/30 transition-colors cursor-pointer"
                                                    >
                                                        <div>
                                                            <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-0.5 flex items-center gap-1">
                                                                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25" /></svg>
                                                                ห้องพักหลัก
                                                            </div>
                                                            <div className="font-semibold text-slate-900 dark:text-slate-100 truncate tabular-nums">{getRoomNumber(contract.main_room_id)}</div>
                                                        </div>
                                                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 truncate tabular-nums">
                                                            {formatDateTH(contract.main_start_date) || '-'} - {formatDateTH(contract.main_end_date) || '-'}
                                                        </div>
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            if (contract.waitlist_id) {
                                                                window.location.href = `/allocate/${contract.waitlist_id}`;
                                                            } else {
                                                                alert('ไม่พบ Waitlist ที่ผูกกับสัญญานี้');
                                                            }
                                                        }}
                                                        className="shrink-0 w-[164px] rounded-xl border border-dashed border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-900/10 p-3 flex flex-col justify-between text-left hover:bg-amber-100/50 hover:border-amber-400 transition-colors cursor-pointer group"
                                                    >
                                                        <div>
                                                            <div className="text-xs font-medium text-amber-700 dark:text-amber-400 mb-0.5 flex items-center gap-1">
                                                                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
                                                                จัดสรรห้องหลัก
                                                            </div>
                                                            <div className="font-semibold text-amber-800 dark:text-amber-300 truncate flex items-center gap-1">
                                                                คลิกเพื่อเลือก
                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" /></svg>
                                                            </div>
                                                        </div>
                                                        <div className="text-xs text-amber-700/80 dark:text-amber-500 mt-1.5 truncate tabular-nums">
                                                            {formatDateTH(contract.main_start_date) || '-'} - {formatDateTH(contract.main_end_date) || '-'}
                                                        </div>
                                                    </button>
                                                )}

                                                {contract.move_to_room_id && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRoomClick(contract.move_to_room_id)}
                                                        className="shrink-0 w-[164px] rounded-xl border border-sky-200 dark:border-sky-900/50 bg-sky-50/50 dark:bg-sky-950/20 p-3 flex flex-col justify-between text-left hover:bg-sky-100/50 dark:hover:bg-sky-900/30 transition-colors cursor-pointer"
                                                    >
                                                        <div>
                                                            <div className="text-xs font-medium text-sky-700 dark:text-sky-400 mb-0.5 flex items-center gap-1">
                                                                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" /></svg>
                                                                ย้ายห้องไปที่
                                                            </div>
                                                            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">{getRoomNumber(contract.move_to_room_id)}</div>
                                                        </div>
                                                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 truncate tabular-nums">
                                                            {formatDateTH(contract.move_start_date) || '-'} - {formatDateTH(contract.move_end_date) || '-'}
                                                        </div>
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Actions */}
                                    {isEditable && (
                                        <div className="flex flex-wrap items-center justify-end gap-2 lg:pl-5 lg:border-l border-slate-100 pt-3 lg:pt-0 mt-1 lg:mt-0 shrink-0">
                                            <button
                                                onClick={() => handleEditClick(contract)}
                                                className="h-9 w-9 rounded-lg border border-slate-200 bg-white flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-[#0A2647] transition-colors cursor-pointer"
                                                title="แก้ไขข้อมูล"
                                                aria-label={`แก้ไขสัญญา ${contract.tenant_name}`}
                                            >
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125" /></svg>
                                            </button>

                                            {contract.status !== 'cancelled' && (
                                                <button
                                                    onClick={() => openCancelModal(contract)}
                                                    className="h-9 bg-white hover:bg-red-50 text-red-600 border border-red-200 px-3 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer"
                                                    title="ยกเลิกสัญญา"
                                                >
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 0 0 5.636 5.636m12.728 12.728A9 9 0 0 1 5.636 5.636m12.728 12.728L5.636 5.636" /></svg>
                                                    ยกเลิกสัญญา
                                                </button>
                                            )}
                                            {canDeletePage(profile, 'bookings') && (
                                                <button
                                                    onClick={() => openDeleteModal(contract)}
                                                    className="h-9 bg-white text-red-600 hover:bg-red-50 border border-red-200 px-3 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer"
                                                    title="ลบสัญญา"
                                                >
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
                                                    ลบสัญญา
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {/* Empty State */}
                        {filteredContracts.length === 0 && (
                            <div className="text-center py-16 bg-white rounded-2xl border border-slate-200 border-dashed flex flex-col items-center justify-center p-6">
                                <div className="w-11 h-11 bg-slate-100 border border-slate-200/70 rounded-xl flex items-center justify-center text-slate-400 mb-3">
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z" /></svg>
                                </div>
                                <p className="font-medium text-sm text-slate-700">ไม่พบข้อมูลสัญญาเช่า</p>
                                <p className="text-xs text-slate-400 mt-1 max-w-sm">ไม่พบรายการที่ตรงกับเงื่อนไขการกรอง หรือยังไม่มีสัญญาในระบบขณะนี้</p>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* ─── Create Booking Modal ─── */}
            {isCreateModalOpen && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-5xl overflow-hidden shadow-lg flex flex-col max-h-[90vh] border border-slate-200">
                        {/* Modal header */}
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center shrink-0 bg-slate-50/70">
                            <div>
                                <h2 className="text-lg font-semibold text-[#0A2647]">สร้างการจองใหม่</h2>
                                <p className="text-xs text-slate-500 mt-0.5">ระบุรายละเอียดสัญญา ข้อมูลผู้เข้าพัก และจัดสรรสถานะห้องพัก</p>
                            </div>
                            <button
                                onClick={() => {
                                    setIsCreateModalOpen(false);
                                    setIsShortTermContract(false);
                                    setRoomFilters({
                                        building: '',
                                        floor: '',
                                        room_type: '',
                                        kitchen: '',
                                        view: '',
                                        search: '',
                                    });
                                }}
                                aria-label="ปิดหน้าต่าง"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
                            </button>
                        </div>

                        {/* Modal body */}
                        <div className="p-6 overflow-y-auto flex-1">
                            <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
                                <form id="create-contract-form" onSubmit={handleCreateContract} className="space-y-6">
                                    {/* Section 1 */}
                                    <div>
                                        <p className="text-xs font-semibold text-[#0A2647] mb-4 flex items-center gap-2">
                                            <span className="w-5 h-5 rounded-md bg-slate-100 text-[#0A2647] flex items-center justify-center text-xs border border-slate-200 tabular-nums">1</span>
                                            ข้อมูลผู้เช่า &amp; ระยะเวลาสัญญา
                                        </p>
                                        <div className="mb-4">
                                            <label className={labelCls}>ชื่อผู้เช่า</label>
                                            <input
                                                type="text"
                                                className={inputCls}
                                                placeholder="กรอกชื่อ-นามสกุลผู้เช่า"
                                                value={createForm.tenant_name}
                                                onChange={(e) => setCreateForm({ ...createForm, tenant_name: e.target.value })}
                                                required
                                            />
                                            {createForm.tenant_name && (() => {
                                                const pref = waitlists.find(w => w.name === createForm.tenant_name);
                                                return pref ? (
                                                    <p className="mt-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 inline-flex items-center gap-1.5">
                                                        <svg className="w-3.5 h-3.5 text-slate-500 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" /></svg>
                                                        ความต้องการ: <span className="text-slate-900 font-medium">{pref.room_type} | ครัว{pref.kitchen_type} | วิว{pref.view_preference}</span>
                                                    </p>
                                                ) : null;
                                            })()}
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            <div>
                                                <label className={labelCls}>วันเริ่มต้นสัญญา <span className="text-red-500">*</span></label>
                                                <input
                                                    type="date"
                                                    className={inputCls}
                                                    value={createForm.contract_start_date}
                                                    onChange={handleCreateStartDateChange}
                                                    required
                                                />
                                            </div>
                                            <div>
                                                <label className={labelCls}>วันเข้าพักก่อนเริ่มสัญญา</label>
                                                <input
                                                    type="date"
                                                    className={inputCls}
                                                    value={createForm.actual_check_in_date}
                                                    onChange={(e) => setCreateForm({ ...createForm, actual_check_in_date: e.target.value })}
                                                />
                                            </div>
                                            <div className="md:col-span-2">
                                                <label className={labelCls}>วันสิ้นสุดสัญญา{isShortTermContract ? '' : ' (1 ปี)'}</label>
                                                <input
                                                    type="date"
                                                    className={inputCls}
                                                    value={createForm.contract_end_date}
                                                    onChange={(e) => {
                                                        if (isShortTermContract) {
                                                            setCreateForm({ ...createForm, contract_end_date: e.target.value });
                                                        }
                                                    }}
                                                    readOnly={!isShortTermContract}
                                                    required
                                                />
                                                {createForm.parent_contract_id && (
                                                    <div className="mt-3 flex items-center gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
                                                        <button
                                                            type="button"
                                                            onClick={() => setIsShortTermContract(prev => !prev)}
                                                            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${isShortTermContract ? 'bg-[#0A2647] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                                                        >
                                                            สัญญาระยะสั้น
                                                        </button>
                                                        <p className="text-xs text-slate-500">
                                                            {isShortTermContract ? 'เปิดสิทธิ์แก้ไขวันสิ้นสุดสัญญาอิสระแล้ว' : 'เปิดปุ่มนี้เพื่อปลดล็อกวันสิ้นสุดสัญญา'}
                                                        </p>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                                            <div>
                                                <label className={labelCls}>ราคาเช่าต่อเดือน (บาท)</label>
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    className={inputCls}
                                                    value={createForm.monthly_rent ? Number(createForm.monthly_rent).toLocaleString("en-US") : ""}
                                                    onChange={(e) => {
                                                        const value = e.target.value.replace(/,/g, "").replace(/\D/g, "");
                                                        setCreateForm({ ...createForm, monthly_rent: value ? Number(value) : 0 });
                                                    }}
                                                    placeholder="เช่น 17,000"
                                                    required
                                                />
                                            </div>
                                            <div>
                                                <label className={labelCls}>ขนาดเตียง</label>
                                                <select
                                                    className={inputCls}
                                                    value={createForm.bed_size || '3.5 ฟุต'}
                                                    onChange={(e) => setCreateForm({ ...createForm, bed_size: e.target.value })}
                                                >
                                                    <option value="3.5 ฟุต">3.5 ฟุต</option>
                                                    <option value="7 ฟุต">7 ฟุต</option>
                                                    <option value="ไม่ระบุ">ไม่ระบุ</option>
                                                </select>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Section 2: Temp Room */}
                                    <div className="pt-4 border-t border-slate-100">
                                        <p className="text-xs font-semibold text-amber-800 mb-4 flex items-center gap-2">
                                            <span className="w-5 h-5 rounded-md bg-amber-50 text-amber-800 flex items-center justify-center text-xs border border-amber-200 tabular-nums">2</span>
                                            ห้องพักชั่วคราว (ไม่บังคับ)
                                        </p>

                                        {!createForm.has_temp_room ? (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const start = createForm.actual_check_in_date || createForm.contract_start_date || '';
                                                    const proposedEnd = start ? addMonths(start, 2) : '';
                                                    const clamped = (createForm.contract_end_date && proposedEnd && new Date(proposedEnd) > new Date(createForm.contract_end_date)) ? createForm.contract_end_date : proposedEnd;
                                                    setCreateForm({
                                                        ...createForm,
                                                        has_temp_room: true,
                                                        temp_start_date: start,
                                                        temp_end_date: clamped,
                                                    });
                                                }}
                                                className="w-full flex items-center justify-center gap-2 py-3.5 bg-amber-50/40 dark:bg-amber-900/25 border border-dashed border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 rounded-xl text-sm font-medium hover:bg-amber-50 dark:hover:bg-amber-900/40 hover:border-amber-400 transition-colors cursor-pointer"
                                            >
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
                                                ระบุห้องพักชั่วคราว (กรณีเข้าอยู่ก่อนห้องหลักพร้อมใช้งาน)
                                            </button>
                                        ) : (
                                            <div className="bg-amber-50/40 border border-amber-200/70 rounded-xl p-4 relative">
                                                <div className="absolute top-3.5 right-3.5 flex gap-2">
                                                    {createForm.temp_room_id && (
                                                        <button
                                                            type="button"
                                                            onClick={moveCreateTempToMain}
                                                            className="text-xs px-2.5 py-1 bg-white text-emerald-700 border border-emerald-200 rounded-lg font-medium hover:bg-emerald-50 transition-colors cursor-pointer"
                                                        >
                                                            ตั้งเป็นห้องหลัก
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => setCreateForm({ ...createForm, has_temp_room: false, temp_room_id: '', temp_start_date: '', temp_end_date: '' })}
                                                        className="text-xs px-2.5 py-1 bg-white text-red-600 border border-red-200 rounded-lg font-medium hover:bg-red-50 transition-colors cursor-pointer"
                                                    >
                                                        ยกเลิก
                                                    </button>
                                                </div>
                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-8">
                                                    <div>
                                                        <label className={labelCls}>เริ่มเข้าพักห้องชั่วคราว</label>
                                                        <input
                                                            type="date"
                                                            className="w-full bg-white border border-amber-200 rounded-lg px-3.5 py-2.5 text-sm font-medium outline-none focus:ring-2 focus:ring-amber-400/25"
                                                            value={createForm.temp_start_date}
                                                            onChange={handleCreateTempStartDateChange}
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className={labelCls}>ย้ายออกไปห้องหลัก</label>
                                                        <input
                                                            type="date"
                                                            className="w-full bg-white border border-amber-200 rounded-lg px-3.5 py-2.5 text-sm font-medium outline-none focus:ring-2 focus:ring-amber-400/25"
                                                            value={createForm.temp_end_date}
                                                            onChange={handleCreateTempEndDateChange}
                                                        />
                                                    </div>
                                                </div>
                                                <div className="space-y-3 mt-4 pt-4 border-t border-amber-200/50">
                                                    <label className="block text-xs font-medium text-amber-900">เลือกห้องพักชั่วคราวที่ว่าง</label>
                                                    {renderCreateTempRoomSelector()}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </form>

                                {/* Right Pane: Main Room Picker Display */}
                                <div className="space-y-4 bg-slate-50 border border-slate-200 rounded-2xl p-5 flex flex-col justify-between overflow-hidden">
                                    <div>
                                        <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200">
                                            <div>
                                                <p className="text-xs font-semibold text-slate-700">เลือกห้องพักหลัก (Main Room)</p>
                                                <p className="text-xs text-slate-500 mt-0.5">ห้องที่ผูกกับสัญญาหลักตามระยะเวลาจริง</p>
                                            </div>
                                            {!isRenewalMode && createForm.main_room_id && (
                                                <button
                                                    type="button"
                                                    onClick={moveCreateMainToTemp}
                                                    className="text-xs px-2.5 py-1 bg-white text-amber-800 border border-amber-200 rounded-lg font-medium hover:bg-amber-50 transition-colors cursor-pointer"
                                                >
                                                    เปลี่ยนเป็นห้องชั่วคราว
                                                </button>
                                            )}
                                        </div>

                                        <div className="mt-4">
                                            {isRenewalMode ? (
                                                <div className="rounded-xl border border-slate-200 bg-white p-4">
                                                    <p className="text-xs font-medium text-slate-500">ห้องเดิมที่ใช้ต่อสัญญา</p>
                                                    {renewalRoom ? (
                                                        <>
                                                            <p className="mt-1.5 text-xl font-semibold text-[#0A2647] tabular-nums">ห้อง {renewalRoom.room_number}</p>
                                                            <p className="text-xs text-slate-600 mt-1">
                                                                {[renewalRoom.room_type, renewalRoom.view_direction ? `วิว${renewalRoom.view_direction}` : null, renewalRoom.kitchen_type ? `ครัว${renewalRoom.kitchen_type}` : null].filter(Boolean).join(' · ')}
                                                            </p>
                                                        </>
                                                    ) : (
                                                        <p className="mt-2 text-sm text-slate-500">ไม่พบข้อมูลห้องเดิม</p>
                                                    )}
                                                </div>
                                            ) : createForm.contract_start_date && createForm.contract_end_date ? (
                                                (() => {
                                                    const start = createForm.main_start_date || createForm.contract_start_date;
                                                    const end = createForm.main_end_date || createForm.contract_end_date;
                                                    const customerPref = waitlists.find(w => w.name === createForm.tenant_name) || {};
                                                    const lockedRooms = computeLockedRooms(contracts, intentions, start, end, null);
                                                    const availableRooms = rooms.filter(r => isRoomAvailable(contracts, intentions, r.id, start, end) && applyRoomFilters(r) && !lockedRooms.has(r.id));
                                                    const isMatch = (prefVal: any, roomVal: any) => (!prefVal || prefVal === 'ไม่ระบุ' || prefVal === '-') ? true : prefVal === roomVal;
                                                    const perfectMatchRooms = availableRooms.filter(r => isMatch(customerPref.room_type, r.room_type) && isMatch(customerPref.kitchen_type, r.kitchen_type) && isMatch(customerPref.view_preference, r.view_direction));
                                                    const otherRooms = availableRooms.filter(r => !perfectMatchRooms.includes(r));

                                                    if (availableRooms.length === 0) {
                                                        return (
                                                            <div className="flex items-center gap-2 bg-red-50 border border-red-200/70 rounded-xl p-4 text-xs text-red-700 font-medium">
                                                                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m9.75 9.75 4.5 4.5m0-4.5-4.5 4.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
                                                                ไม่มีห้องว่างในระบบในช่วงเวลาที่เลือก
                                                            </div>
                                                        );
                                                    }

                                                    const RoomCard = ({ room, isMatchRoom }: { room: any; isMatchRoom: boolean }) => {
                                                        const isSelected = createForm.main_room_id === room.id;
                                                        const fw = getRoomFreeWindow(contracts, room.id, start, end);
                                                        return (
                                                            <button
                                                                type="button"
                                                                onClick={() => setCreateForm({ ...createForm, main_room_id: createForm.main_room_id === room.id ? '' : room.id })}
                                                                className={`relative text-left rounded-xl p-3 border text-xs font-medium transition-colors cursor-pointer ${isSelected ? 'border-[#0A2647] bg-white ring-2 ring-[#0A2647]/15 dark:border-[#e8d8c3]/40 dark:bg-white/10' : 'border-slate-200 bg-white hover:border-slate-300'}`}
                                                            >
                                                                <p className="font-semibold text-sm text-slate-900 tabular-nums">ห้อง {room.room_number}</p>
                                                                <p className="text-slate-500 mt-1 truncate">{room.room_type || '-'}</p>
                                                                {isMatchRoom && (
                                                                    <span className="absolute top-2.5 right-2.5 text-amber-500" title="ตรงสเปก">
                                                                        <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>
                                                                    </span>
                                                                )}
                                                            </button>
                                                        );
                                                    };

                                                    return (
                                                        <div className="space-y-4 max-h-[40vh] overflow-y-auto pr-1">
                                                            {/* ตัวกรองสำหรับห้องหลัก */}
                                                            <div className="grid grid-cols-3 gap-2 bg-slate-100 p-2.5 rounded-xl border border-slate-200/80 sticky top-0 z-10">
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-600 mb-1">ประเภทห้อง</label>
                                                                    <select
                                                                        className="w-full bg-white border border-slate-200 rounded-lg p-1.5 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/20"
                                                                        value={roomFilters.room_type}
                                                                        onChange={(e) => setRoomFilters({ ...roomFilters, room_type: e.target.value })}
                                                                    >
                                                                        <option value="">ทุกประเภท</option>
                                                                        {roomTypeOptions.map((value) => (
                                                                            <option key={value} value={value}>{value}</option>
                                                                        ))}
                                                                    </select>
                                                                </div>
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-600 mb-1">ประเภทครัว</label>
                                                                    <select
                                                                        className="w-full bg-white border border-slate-200 rounded-lg p-1.5 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/20"
                                                                        value={roomFilters.kitchen}
                                                                        onChange={(e) => setRoomFilters({ ...roomFilters, kitchen: e.target.value })}
                                                                    >
                                                                        <option value="">ทุกประเภท</option>
                                                                        {kitchenOptions.map((value) => (
                                                                            <option key={value} value={value}>{value}</option>
                                                                        ))}
                                                                    </select>
                                                                </div>
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-600 mb-1">วิว</label>
                                                                    <select
                                                                        className="w-full bg-white border border-slate-200 rounded-lg p-1.5 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/20"
                                                                        value={roomFilters.view}
                                                                        onChange={(e) => setRoomFilters({ ...roomFilters, view: e.target.value })}
                                                                    >
                                                                        <option value="">ทุกวิว</option>
                                                                        {viewOptions.map((value) => (
                                                                            <option key={value} value={value}>{value}</option>
                                                                        ))}
                                                                    </select>
                                                                </div>
                                                            </div>

                                                            {perfectMatchRooms.length > 0 && (
                                                                <div>
                                                                    <p className="text-xs font-medium text-amber-800 mb-1.5 flex items-center gap-1">
                                                                        <svg className="w-3.5 h-3.5 text-amber-500" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>
                                                                        ตรงสเปกแนะนำ
                                                                    </p>
                                                                    <div className="grid grid-cols-2 gap-2">
                                                                        {perfectMatchRooms.map(r => <RoomCard key={r.id} room={r} isMatchRoom={true} />)}
                                                                    </div>
                                                                </div>
                                                            )}
                                                            {otherRooms.length > 0 && (
                                                                <div>
                                                                    <p className="text-xs font-medium text-slate-500 mb-1.5">ห้องว่างทั่วไป</p>
                                                                    <div className="grid grid-cols-2 gap-2">
                                                                        {otherRooms.map(r => <RoomCard key={r.id} room={r} isMatchRoom={false} />)}
                                                                    </div>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })()
                                            ) : (
                                                <div className="text-center py-8 text-slate-400 text-xs bg-white border border-slate-200 rounded-xl border-dashed">
                                                    กรุณาระบุวันเริ่มสัญญาเพื่อให้ระบบคำนวณห้องว่าง
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Action Footers inside right pane */}
                                    {createForm.main_room_id && (() => {
                                        const r = rooms.find(room => room.id === createForm.main_room_id);
                                        return r ? (
                                            <div className="bg-emerald-50 border border-emerald-200/70 rounded-xl p-3 flex items-center gap-2">
                                                <svg className="w-4 h-4 text-emerald-700 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" /></svg>
                                                <p className="text-xs font-medium text-emerald-800">จัดสรรเสร็จสิ้น: ห้องหลัก {r.room_number}</p>
                                            </div>
                                        ) : null;
                                    })()}
                                </div>
                            </div>
                        </div>

                        {/* Modal footer */}
                        <div className="px-6 py-4 border-t border-slate-200/80 flex gap-3 shrink-0 bg-slate-50/70">
                            <button
                                type="button"
                                onClick={() => {
                                    setIsCreateModalOpen(false);
                                    setIsShortTermContract(false);
                                    setRoomFilters({
                                        building: '',
                                        floor: '',
                                        room_type: '',
                                        kitchen: '',
                                        view: '',
                                        search: '',
                                    });
                                }}
                                className="flex-1 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                                ย้อนกลับ
                            </button>
                            <button
                                type="submit"
                                form="create-contract-form"
                                className="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-[#0A2647] rounded-lg hover:bg-[#133863] transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" /></svg>
                                บันทึกการสร้างจอง
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ─── Cancel Contract Modal ─── */}
            {isCancelModalOpen && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-lg flex flex-col border border-slate-200">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <div>
                                <h2 className="text-base font-semibold text-[#0A2647]">ยืนยันยกเลิกสัญญา</h2>
                                <p className="text-xs text-slate-500 mt-0.5">ระบุวันที่ผู้เช่าย้ายออกจริงออกจากห้องพัก</p>
                            </div>
                            <button onClick={() => setIsCancelModalOpen(false)} aria-label="ปิดหน้าต่าง" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"><svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg></button>
                        </div>
                        <div className="p-6 space-y-4">
                            <div className="p-4 bg-red-50 border border-red-200/70 rounded-xl">
                                <p className="text-xs font-medium text-red-800">คุณกำลังยกเลิกสัญญาของ:</p>
                                <p className="text-sm font-semibold text-slate-900 mt-0.5">{cancelTenantName}</p>
                            </div>
                            <div>
                                <label className={labelCls}>วันที่ย้ายออกจริง</label>
                                <input
                                    type="date"
                                    className={inputCls}
                                    value={cancelEndDate}
                                    onChange={(e) => setCancelEndDate(e.target.value)}
                                />
                            </div>
                        </div>
                        <div className="px-6 py-4 border-t border-slate-200/80 flex gap-3 bg-slate-50/70">
                            <button
                                type="button"
                                onClick={() => setIsCancelModalOpen(false)}
                                className="flex-1 px-4 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                                ปิดหน้าต่าง
                            </button>
                            <button
                                type="button"
                                onClick={handleCancelContract}
                                className="flex-1 px-4 py-2.5 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors cursor-pointer"
                            >
                                ยืนยันยกเลิกสัญญา
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ─── Delete Contract Modal ─── */}
            {isDeleteModalOpen && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-lg flex flex-col border border-slate-200">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <div>
                                <h2 className="text-base font-semibold text-[#0A2647]">ยืนยันการลบสัญญา</h2>
                                <p className="text-xs text-slate-500 mt-0.5">การกระทำนี้จะลบสัญญาและข้อมูลที่เกี่ยวข้อง ไม่สามารถกู้คืนได้</p>
                            </div>
                            <button onClick={() => setIsDeleteModalOpen(false)} aria-label="ปิดหน้าต่าง" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"><svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg></button>
                        </div>
                        <div className="p-6 space-y-4">
                            <div className="p-4 bg-red-50 border border-red-200/70 rounded-xl">
                                <p className="text-xs font-medium text-red-800">คุณกำลังจะลบสัญญาของ:</p>
                                <p className="text-sm font-semibold text-slate-900 mt-0.5">{deleteTenantName}</p>
                                <p className="text-xs text-red-700 mt-1.5">ข้อมูลจะถูกย้ายไปที่จองไม่ระบุห้องแทน</p>
                            </div>
                        </div>
                        <div className="px-6 py-4 border-t border-slate-200/80 flex gap-3 bg-slate-50/70">
                            <button
                                type="button"
                                onClick={() => setIsDeleteModalOpen(false)}
                                className="flex-1 px-4 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                                ปิดหน้าต่าง
                            </button>
                            <button
                                type="button"
                                onClick={handleDeleteContract}
                                className="flex-1 px-4 py-2.5 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors cursor-pointer"
                            >
                                ยืนยันลบสัญญา
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ─── Edit Modal ─── */}
            {isEditModalOpen && editForm && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-2xl overflow-hidden shadow-lg flex flex-col max-h-[90vh] border border-slate-200">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <div>
                                <h2 className="text-base font-semibold text-[#0A2647]">แก้ไขสัญญาเช่าพัก</h2>
                                <p className="text-xs text-slate-500 mt-0.5">ผู้เช่า: <span className="text-slate-800 font-medium">{editForm.tenant_name}</span></p>
                            </div>
                            <button onClick={() => setIsEditModalOpen(false)} aria-label="ปิดหน้าต่าง" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"><svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg></button>
                        </div>

                        <form id="edit-contract-form" onSubmit={handleSaveEdit} className="p-6 space-y-5 overflow-y-auto flex-1">
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className={labelCls}>วันเข้าพักก่อนเริ่มสัญญาจริง</label>
                                    <input type="date" className={inputCls} value={editForm.actual_check_in_date || ''} onChange={(e) => setEditForm({ ...editForm, actual_check_in_date: e.target.value })} />
                                </div>
                                <div>
                                    <label className={labelCls}>ขนาดเตียง</label>
                                    <select
                                        className={inputCls}
                                        value={editForm.bed_size || 'ไม่ระบุ'}
                                        onChange={(e) => setEditForm({ ...editForm, bed_size: e.target.value })}
                                    >
                                        <option value="3.5 ฟุต">3.5 ฟุต</option>
                                        <option value="7 ฟุต">7 ฟุต</option>
                                        <option value="ไม่ระบุ">ไม่ระบุ</option>
                                    </select>
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className={labelCls}>วันเริ่มสัญญา (อ่านอย่างเดียว)</label>
                                    <input type="date" className={`${inputCls} bg-slate-100 cursor-not-allowed`} value={editForm.contract_start_date || ''} disabled />
                                </div>
                                <div>
                                    <label className={labelCls}>วันสิ้นสุดสัญญา (อ่านอย่างเดียว)</label>
                                    <input type="date" className={`${inputCls} bg-slate-100 cursor-not-allowed`} value={editForm.contract_end_date || ''} disabled />
                                </div>
                            </div>

                            {/* Temp Room section inside Edit */}
                            <div className="pt-4 border-t border-slate-100">
                                <p className="text-xs font-semibold text-amber-800 mb-3">การจัดสรรห้องพักชั่วคราว</p>
                                {!editForm.has_temp_room ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const start = editForm.actual_check_in_date || editForm.contract_start_date || '';
                                            const proposedEnd = start ? addMonths(start, 2) : '';
                                            const clamped = (editForm.contract_end_date && proposedEnd && new Date(proposedEnd) > new Date(editForm.contract_end_date)) ? editForm.contract_end_date : proposedEnd;
                                            setEditForm({ ...editForm, has_temp_room: true, temp_start_date: start, temp_end_date: clamped });
                                        }}
                                        className="w-full py-3 bg-amber-50/50 text-amber-800 font-medium text-xs border border-dashed border-amber-300 rounded-xl hover:bg-amber-100/50 transition-colors cursor-pointer"
                                    >
                                        + เพิ่มการใช้งานห้องชั่วคราว
                                    </button>
                                ) : (
                                    <div className="bg-amber-50/40 border border-amber-200 rounded-xl p-4 space-y-3">
                                        <div className="flex justify-between items-center">
                                            <button type="button" onClick={() => setEditRoomPicker('temp')} className="px-3 py-1.5 bg-white border border-amber-300 text-xs font-medium rounded-lg text-slate-800 hover:bg-amber-50 transition-colors cursor-pointer">
                                                {editForm.temp_room_id ? `ห้องที่เลือก: ${getRoomNumber(editForm.temp_room_id)}` : 'คลิกเพื่อเลือกห้องชั่วคราว'}
                                            </button>
                                            <button type="button" onClick={() => setEditForm({ ...editForm, has_temp_room: false, temp_room_id: null, temp_start_date: null, temp_end_date: null })} className="text-xs font-medium text-red-600 hover:underline cursor-pointer">ลบออก</button>
                                        </div>
                                        <div className="grid grid-cols-2 gap-3">
                                            <input type="date" className="p-2 text-xs bg-white border border-amber-200 rounded-lg" value={editForm.temp_start_date || ''} onChange={handleEditTempStartDateChange} />
                                            <input type="date" className="p-2 text-xs bg-white border border-amber-200 rounded-lg" value={editForm.temp_end_date || ''} onChange={handleTempEndDateChange} />
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Main Room selector inside Edit */}
                            <div className="pt-4 border-t border-slate-100">
                                <p className="text-xs font-semibold text-slate-700 mb-3">การจัดสรรห้องพักหลัก</p>
                                {!editForm.main_room_id ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (editForm.waitlist_id) {
                                                setIsEditModalOpen(false);
                                                window.location.href = `/allocate/${editForm.waitlist_id}`;
                                            } else {
                                                alert('ไม่พบ Waitlist ที่ผูกกับสัญญานี้');
                                            }
                                        }}
                                        className="w-full py-3 bg-slate-50 text-[#0A2647] font-medium text-xs border border-dashed border-slate-300 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
                                    >
                                        + จัดสรรห้องพักหลัก
                                    </button>
                                ) : (
                                    <div className="bg-slate-50/70 border border-slate-200 rounded-xl p-4 space-y-3">
                                        <div className="flex justify-between items-center">
                                            <button type="button" onClick={() => setEditRoomPicker('main')} className="px-3 py-1.5 bg-white border border-slate-300 text-xs font-medium rounded-lg text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer">
                                                ห้องหลัก: {getRoomNumber(editForm.main_room_id)}
                                            </button>
                                            <button type="button" onClick={() => setEditForm({ ...editForm, main_room_id: null, main_start_date: null, main_end_date: null })} className="text-xs font-medium text-red-600 hover:underline cursor-pointer">ลบออก</button>
                                        </div>
                                        <div className="grid grid-cols-2 gap-3">
                                            <input type="date" className="p-2 text-xs bg-white border border-slate-200 rounded-lg" value={editForm.main_start_date || ''} onChange={handleEditMainStartDateChange} />
                                            <input type="date" className="p-2 text-xs bg-white border border-slate-200 rounded-lg" value={editForm.main_end_date || ''} onChange={handleEditMainEndDateChange} />
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Move Room section inside Edit */}
                            <div className="pt-4 border-t border-slate-100">
                                <p className="text-xs font-semibold text-slate-700 mb-3">ย้ายห้อง (ถ้ามี)</p>
                                <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4">
                                    <div className="flex flex-col gap-3">
                                        <label className={labelCls}>วันที่ต้องการย้ายเข้าห้องใหม่</label>
                                        <div className="flex gap-3">
                                            <input type="date" className="p-2 text-xs bg-white border border-slate-200 rounded-lg flex-1"
                                                min={editForm.main_start_date || editForm.actual_check_in_date || editForm.contract_start_date || undefined}
                                                value={editForm.move_start_date || ''}
                                                onChange={handleMoveStartDateChange} />
                                            <button
                                                type="button"
                                                onClick={handleRedirectToMoveAllocate}
                                                disabled={!editForm.move_start_date}
                                                className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors ${!editForm.move_start_date ? 'bg-slate-200 text-slate-400 cursor-not-allowed' : 'bg-[#0A2647] text-white hover:bg-[#133863] cursor-pointer'}`}
                                            >
                                                ดำเนินการย้ายห้อง
                                            </button>
                                        </div>
                                        {editForm.move_to_room_id && (
                                            <div className="mt-2 p-3 bg-sky-50 border border-sky-200 rounded-lg flex items-center justify-between">
                                                <div className="flex items-center gap-2">
                                                    <svg className="w-4 h-4 text-sky-700" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" /></svg>
                                                    <p className="text-xs font-medium text-sky-900">จองย้ายไปห้อง: {getRoomNumber(editForm.move_to_room_id)}</p>
                                                </div>
                                                <button type="button" onClick={() => setEditForm({ ...editForm, move_to_room_id: null, move_start_date: null, move_end_date: null })} className="text-xs text-red-600 font-medium hover:underline cursor-pointer">ยกเลิกการย้าย</button>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </form>

                        <div className="px-6 py-4 border-t border-slate-200/80 flex gap-3 bg-slate-50/70">
                            <button type="button" onClick={() => setIsEditModalOpen(false)} className="flex-1 py-2.5 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer">ยกเลิก</button>
                            <button type="submit" form="edit-contract-form" className="flex-1 py-2.5 bg-[#0A2647] text-white rounded-lg text-xs font-medium hover:bg-[#133863] transition-colors cursor-pointer">บันทึกการเปลี่ยนแปลง</button>
                        </div>
                    </div>
                </div>
            )}

            {/* ─── Edit Room Picker Inner Sub-Modal ─── */}
            {editRoomPicker && editForm && (
                <div className="fixed inset-0 bg-slate-950/50 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden shadow-lg flex flex-col border border-slate-200">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <p className="font-semibold text-sm text-[#0A2647]">เลือกรายการห้องพักที่ว่าง</p>
                            <button onClick={() => setEditRoomPicker(null)} aria-label="ปิดหน้าต่าง" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"><svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg></button>
                        </div>
                        <div className="p-6 overflow-y-auto flex-1">
                            {editRoomPicker === 'temp' && (() => {
                                const lockedEditTemp = computeLockedRooms(contracts, intentions, editForm.temp_start_date, editForm.temp_end_date, editForm.id);
                                return renderRoomButtonGrid(
                                    rooms.filter(r => r.id !== editForm.main_room_id && isRoomAvailable(contracts, intentions, r.id, editForm.temp_start_date, editForm.temp_end_date, editForm.id) && applyRoomFilters(r) && !lockedEditTemp.has(r.id)),
                                    editForm.temp_room_id,
                                    (roomId) => {
                                        let nextTempEnd = editForm.temp_end_date;
                                        if (!nextTempEnd) {
                                            const start = editForm.temp_start_date || editForm.actual_check_in_date || editForm.main_start_date || editForm.contract_start_date || '';
                                            const defaultEnd = start ? addMonths(start, 2) : '';
                                            nextTempEnd = (editForm.contract_end_date && defaultEnd && new Date(defaultEnd) > new Date(editForm.contract_end_date)) ? editForm.contract_end_date : defaultEnd;
                                        }
                                        setEditForm({ ...editForm, temp_room_id: roomId, temp_end_date: nextTempEnd });
                                        setEditRoomPicker(null);
                                    },
                                    { searchStart: editForm.temp_start_date, searchEnd: editForm.temp_end_date }
                                );
                            })()}
                            {editRoomPicker === 'main' && (() => {
                                const lockedEditMain = computeLockedRooms(contracts, intentions, editForm.main_start_date, editForm.main_end_date, editForm.id);
                                return renderRoomButtonGrid(
                                    rooms.filter(r => isRoomAvailable(contracts, intentions, r.id, editForm.main_start_date, editForm.main_end_date, editForm.id) && applyRoomFilters(r) && !lockedEditMain.has(r.id)),
                                    editForm.main_room_id,
                                    (roomId) => { setEditForm({ ...editForm, main_room_id: roomId }); setEditRoomPicker(null); },
                                    { searchStart: editForm.main_start_date, searchEnd: editForm.main_end_date }
                                );
                            })()}
                            {editRoomPicker === 'move' && (() => {
                                const lockedEditMove = computeLockedRooms(contracts, intentions, editForm.move_start_date, editForm.move_end_date, editForm.id);
                                return renderRoomButtonGrid(
                                    rooms.filter(r => isRoomAvailable(contracts, intentions, r.id, editForm.move_start_date, editForm.move_end_date, editForm.id) && applyRoomFilters(r) && !lockedEditMove.has(r.id)),
                                    editForm.move_to_room_id,
                                    (roomId) => { setEditForm({ ...editForm, move_to_room_id: roomId }); setEditRoomPicker(null); },
                                    { searchStart: editForm.move_start_date, searchEnd: editForm.move_end_date }
                                );
                            })()}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}