'use client';

import { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canEditPage } from '../../lib/permissions';
import { logAudit, describeChanges } from '../../lib/audit';

// 1. เพิ่ม floor ใน Interface
interface Room {
    id: string;
    room_number: string;
    floor: number | null; 
    building?: string | null;
    room_type: string;
    kitchen_type: string;
    view_direction: string;
}

interface ContractInfo {
    id: string;
    tenant_name: string;
    status: string | null;
    main_room_id: string | null;
    temp_room_id: string | null;
    move_to_room_id: string | null;
    contract_start_date: string;
    contract_end_date: string;
    main_start_date: string | null;
    main_end_date: string | null;
    temp_start_date: string | null;
    temp_end_date: string | null;
    move_start_date: string | null;
    move_end_date: string | null;
}

const formatDate = (dateStr: string | null | undefined): string => {
    if (!dateStr) return '?';
    const [y, m, d] = dateStr.split('-');
    return `${d}-${m}-${y}`;
};

export default function RoomsPage() {
    const { profile } = useAuth();
    const userCanEdit = canEditPage(profile, 'rooms');
    const [rooms, setRooms] = useState<Room[]>([]);
    const [contracts, setContracts] = useState<ContractInfo[]>([]);
    const [loading, setLoading] = useState(true);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editId, setEditId] = useState<string | null>(null);

    const [filterBuilding, setFilterBuilding] = useState('');
    const [filterFloor, setFilterFloor] = useState('');
    const [filterRoomType, setFilterRoomType] = useState('');
    const [filterKitchen, setFilterKitchen] = useState('');
    const [filterView, setFilterView] = useState('');

    const [formData, setFormData] = useState({
        room_number: '',
        room_type: 'One Bedroom',
        kitchen_type: 'ครัวหลัง',
        view_direction: 'ทิศตะวันออก'
    });

    const searchParams = useSearchParams();

    useEffect(() => {
        fetchRooms();
        fetchContracts();
    }, []);

    useEffect(() => {
        if (userCanEdit && searchParams.get('quickAction') === 'newRoom') {
            handleOpenModal();
        }
    }, [searchParams, userCanEdit]);

    useEffect(() => {
        let newKitchen = formData.kitchen_type;
        let newView = formData.view_direction;
        let changed = false;

        const strictKitchenTypes = ['One Bedroom', 'Triple Bedroom', 'One Bedroom Suite'];
        
        if (strictKitchenTypes.includes(formData.room_type)) {
            if (newKitchen !== 'ครัวหลัง') {
                newKitchen = 'ครัวหลัง';
                changed = true;
            }
        }

        if (formData.room_type === 'One Bedroom') {
            if (newView !== 'ทิศตะวันออก') {
                newView = 'ทิศตะวันออก';
                changed = true;
            }
        } else if (formData.room_type === 'One Bedroom Suite') {
            if (newView === 'ทิศตะวันตก') {
                newView = 'ทิศตะวันออก';
                changed = true;
            }
        }

        if (changed) {
            setFormData(prev => ({ ...prev, kitchen_type: newKitchen, view_direction: newView }));
        }
    }, [formData.room_type]);

    async function fetchRooms() {
        setLoading(true);
        const { data, error } = await supabase
            .from('rooms')
            .select('*')
            .order('room_number', { ascending: true });

        if (data) setRooms(data);
        if (error) console.error(error);
        setLoading(false);
    }

    async function fetchContracts() {
        const { data, error } = await supabase
            .from('contracts')
            .select('id, tenant_name, status, main_room_id, temp_room_id, move_to_room_id, contract_start_date, contract_end_date, main_start_date, main_end_date, temp_start_date, temp_end_date, move_start_date, move_end_date')
            .neq('status', 'completed')
            .neq('status', 'cancelled');
        if (data) setContracts(data);
        if (error) console.error(error);
    }

    const handleOpenModal = (room?: Room) => {
        if (room) {
            setEditId(room.id);
            setFormData({
                room_number: room.room_number,
                room_type: room.room_type,
                kitchen_type: room.kitchen_type,
                view_direction: room.view_direction
            });
        } else {
            setEditId(null);
            setFormData({
                room_number: '',
                room_type: 'One Bedroom',
                kitchen_type: 'ครัวหลัง',
                view_direction: 'ทิศตะวันออก'
            });
        }
        setIsModalOpen(true);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        // 2. ลอจิกดึงตัวเลขชั้นและ building จากหมายเลขห้อง
        let calculatedFloor = null;
        let calculatedBuilding = null;

        const buildingMatch = formData.room_number.match(/^[A-Za-z]+/);
        if (buildingMatch) {
            calculatedBuilding = buildingMatch[0];
        }

        const numberMatch = formData.room_number.match(/\d+/); 
        
        if (numberMatch) {
            const numStr = numberMatch[0];
            if (numStr.length >= 3) {
                calculatedFloor = parseInt(numStr.slice(0, -2), 10);
            } else {
                calculatedFloor = parseInt(numStr, 10);
            }
        }

        // 3. รวมค่า floor และ building เข้าไปในข้อมูลที่จะส่งไป Database
        const payload = {
            ...formData,
            floor: calculatedFloor,
            building: calculatedBuilding
        };

        if (editId) {
            const { error } = await supabase
                .from('rooms')
                .update(payload)
                .eq('id', editId);

            if (error) {
                alert('เกิดข้อผิดพลาดในการแก้ไข: ' + error.message);
            } else {
                await logAudit(profile, 'rooms', 'update', editId, 'แก้ไขข้อมูลห้อง', describeChanges(payload));
            }
        } else {
            const { data, error } = await supabase
                .from('rooms')
                .insert([payload])
                .select('id');

            if (error) {
                alert('เกิดข้อผิดพลาดในการเพิ่มข้อมูล: ' + error.message);
            } else {
                const newId = data?.[0]?.id ?? null;
                if (newId) await logAudit(profile, 'rooms', 'create', newId, 'เพิ่มข้อมูลห้อง', payload);
            }
        }

        setIsModalOpen(false);
        fetchRooms();
    };

    const handleDelete = async (id: string, roomNumber: string) => {
        if (confirm(`คุณแน่ใจหรือไม่ที่จะลบห้อง ${roomNumber}? ข้อมูลนี้ไม่สามารถกู้คืนได้`)) {
            const { error } = await supabase.from('rooms').delete().eq('id', id);
            if (error) {
                alert('ไม่สามารถลบได้ อาจมีข้อมูลผูกอยู่กับห้องนี้');
            } else {
                await logAudit(profile, 'rooms', 'delete', id, 'ลบข้อมูลห้อง', null);
                fetchRooms();
            }
        }
    };

    const strictKitchenTypes = ['One Bedroom', 'Triple Bedroom', 'One Bedroom Suite'];

    const uniqueBuildings = useMemo(
        () => Array.from(new Set(rooms.map(r => r.building || '').filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
        [rooms]
    );

    const uniqueFloors = useMemo(
        () => Array.from(new Set(rooms.map(r => r.floor).filter((f): f is number => f !== null && f !== undefined))).sort((a, b) => Number(a) - Number(b)),
        [rooms]
    );

    const uniqueKitchens = useMemo(
        () => Array.from(new Set(rooms.map(r => r.kitchen_type).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [rooms]
    );

    const uniqueRoomTypes = useMemo(
        () => Array.from(new Set(rooms.map(r => r.room_type).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [rooms]
    );

    const uniqueViews = useMemo(
        () => Array.from(new Set(rooms.map(r => r.view_direction).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [rooms]
    );

    const filteredRooms = useMemo(
        () => rooms.filter(room => {
            const matchBuilding = filterBuilding === '' || room.building === filterBuilding;
            const matchFloor = filterFloor === '' || String(room.floor ?? '') === filterFloor;
            const matchRoomType = filterRoomType === '' || room.room_type === filterRoomType;
            const matchKitchen = filterKitchen === '' || room.kitchen_type === filterKitchen;
            const matchView = filterView === '' || room.view_direction === filterView;
            return matchBuilding && matchFloor && matchRoomType && matchKitchen && matchView;
        }),
        [rooms, filterBuilding, filterFloor, filterRoomType, filterKitchen, filterView]
    );

    return (
        <div className="flex-1 p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
            {/* Header Section */}
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold text-[#0A2647] tracking-tight">ห้องพักทั้งหมด</h1>
                    <p className="text-sm text-slate-500 mt-1 tabular-nums">
                        จัดการข้อมูลห้องพักและตรวจสอบผู้เช่าปัจจุบัน ({rooms.length} ห้อง)
                    </p>
                </div>
                {userCanEdit && (
                    <button
                        onClick={() => handleOpenModal()}
                        className="self-start sm:self-auto bg-[#0A2647] hover:bg-[#133863] text-white px-4 py-2.5 rounded-lg text-sm font-medium dark:bg-[#e8d8c3] dark:hover:bg-[#d8c4aa] dark:text-[#041C32] flex items-center gap-2 transition-[background-color,transform] duration-150 active:scale-[0.98] whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                    >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                        </svg>
                        เพิ่มห้องพักใหม่
                    </button>
                )}
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex items-center gap-4">
                    <div className="w-11 h-11 bg-slate-100 text-[#0A2647] rounded-xl flex items-center justify-center border border-slate-200/70 shrink-0">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 21h19.5m-18-18v18m10.5-18v18m6-13.5V21M6.75 6.75h.75m-.75 3h.75m-.75 3h.75m3-6h.75m-.75 3h.75m-.75 3h.75M6.75 21v-3.375c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21M3 3h12m-.75 4.5H21m-3.75 3.75h.008v.008h-.008v-.008Zm0 3h.008v.008h-.008v-.008Zm0 3h.008v.008h-.008v-.008Z" />
                        </svg>
                    </div>
                    <div>
                        <p className="text-xs font-medium text-slate-500">รวมทุกตึก</p>
                        <p className="text-2xl font-semibold text-[#0A2647] tabular-nums mt-0.5">
                            {rooms.length} <span className="text-sm font-normal text-slate-500">ห้อง</span>
                        </p>
                    </div>
                </div>

                {uniqueBuildings.map((building, index) => {
                    const buildingRoomCount = rooms.filter(r => r.building === building).length;

                    return (
                        <div key={index} className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex items-center gap-4">
                            <div className="w-11 h-11 bg-slate-100 text-[#0A2647] rounded-xl flex items-center justify-center text-base font-semibold border border-slate-200/70 shrink-0">
                                {building || '-'}
                            </div>
                            <div>
                                <p className="text-xs font-medium text-slate-500">ตึก {building || 'ไม่ระบุ'}</p>
                                <p className="text-2xl font-semibold text-[#0A2647] tabular-nums mt-0.5">
                                    {buildingRoomCount} <span className="text-sm font-normal text-slate-500">ห้อง</span>
                                </p>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Filters Section */}
            <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5 px-1.5 text-xs font-medium text-slate-500">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" />
                    </svg>
                    ตัวกรอง
                </div>
                <select value={filterBuilding} onChange={(e) => setFilterBuilding(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 min-w-[112px] cursor-pointer hover:border-slate-300 transition-colors">
                    <option value="">ทุกตึก</option>
                    {uniqueBuildings.map((building, i) => (
                        <option key={i} value={building}>{building}</option>
                    ))}
                </select>
                <select value={filterFloor} onChange={(e) => setFilterFloor(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 min-w-[100px] cursor-pointer hover:border-slate-300 transition-colors">
                    <option value="">ทุกชั้น</option>
                    {uniqueFloors.map((floor, i) => (
                        <option key={i} value={String(floor)}>ชั้น {floor}</option>
                    ))}
                </select>
                <select value={filterRoomType} onChange={(e) => setFilterRoomType(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 min-w-[140px] cursor-pointer hover:border-slate-300 transition-colors">
                    <option value="">ทุกประเภทห้อง</option>
                    {uniqueRoomTypes.map((type, i) => (
                        <option key={i} value={type}>{type}</option>
                    ))}
                </select>
                <select value={filterKitchen} onChange={(e) => setFilterKitchen(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 min-w-[120px] cursor-pointer hover:border-slate-300 transition-colors">
                    <option value="">ทุกประเภทครัว</option>
                    {uniqueKitchens.map((kitchen, i) => (
                        <option key={i} value={kitchen}>{kitchen}</option>
                    ))}
                </select>
                <select value={filterView} onChange={(e) => setFilterView(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 min-w-[120px] cursor-pointer hover:border-slate-300 transition-colors">
                    <option value="">ทุกทิศ</option>
                    {uniqueViews.map((view, i) => (
                        <option key={i} value={view}>{view}</option>
                    ))}
                </select>
                <div className="ml-auto bg-slate-100 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200/70 tabular-nums">
                    พบ {filteredRooms.length} ห้อง
                </div>
            </div>

            {/* Main Content / Table */}
            {loading ? (
                <div className="min-h-[40vh] flex items-center justify-center">
                    <div className="w-8 h-8 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
                </div>
            ) : (
                <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm text-slate-700 border-collapse">
                            <thead className="bg-slate-50/90 text-slate-600 font-semibold border-b border-slate-200/80 text-xs">
                                <tr>
                                    <th className="py-3.5 px-4 pl-6">หมายเลขห้อง</th>
                                    <th className="py-3.5 px-4">ตึก</th>
                                    <th className="py-3.5 px-4">ชั้น</th>
                                    <th className="py-3.5 px-4">ประเภทห้อง</th>
                                    <th className="py-3.5 px-4">ประเภทครัว</th>
                                    <th className="py-3.5 px-4">ทิศ / วิว</th>
                                    <th className="py-3.5 px-4">ผู้เช่าปัจจุบัน</th>
                                    <th className="py-3.5 px-4">ผู้เช่าที่จะเข้า</th>
                                    <th className="py-3.5 px-4 pr-6 text-right">จัดการ</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {filteredRooms.map(room => {
                                    const todayStr = new Date().toISOString().slice(0, 10);

                                    // ผู้เช่าปัจจุบัน: contract ที่ครอบคลุมวันนี้ (ผ่าน main_room_id หรือ temp_room_id)
                                    const currentContracts = contracts.filter(c => {
                                        const inMain = c.main_room_id === room.id &&
                                            (c.main_start_date || c.contract_start_date) <= todayStr &&
                                            (c.main_end_date || c.contract_end_date) >= todayStr;
                                        const inTemp = c.temp_room_id === room.id &&
                                            c.temp_start_date && c.temp_end_date &&
                                            c.temp_start_date <= todayStr &&
                                            c.temp_end_date >= todayStr;
                                        const inMove = c.move_to_room_id === room.id &&
                                            c.move_start_date && c.move_end_date &&
                                            c.move_start_date <= todayStr &&
                                            c.move_end_date >= todayStr;
                                        return inMain || inTemp || inMove;
                                    });

                                    // ผู้เช่าที่จะเข้า: contract ที่จะเริ่มในอนาคต
                                    const incomingContracts = contracts.filter(c => {
                                        const mainFuture = c.main_room_id === room.id &&
                                            (c.main_start_date || c.contract_start_date) > todayStr;
                                        const tempFuture = c.temp_room_id === room.id &&
                                            c.temp_start_date && c.temp_start_date > todayStr;
                                        const moveFuture = c.move_to_room_id === room.id &&
                                            c.move_start_date && c.move_start_date > todayStr;
                                        // ไม่นับถ้าเป็นผู้เช่าปัจจุบันอยู่แล้ว
                                        const isAlreadyCurrent = currentContracts.some(cc => cc.id === c.id);
                                        return !isAlreadyCurrent && (mainFuture || tempFuture || moveFuture);
                                    });

                                    return (
                                    <tr key={room.id} className="hover:bg-slate-50/70 transition-colors group">
                                        <td className="py-3.5 px-4 pl-6">
                                            <div className="flex items-center gap-3">
                                                <div className="w-9 h-9 rounded-lg bg-slate-100 border border-slate-200/70 text-[#0A2647] flex items-center justify-center font-semibold text-sm group-hover:bg-[#0A2647] group-hover:text-white group-hover:border-[#0A2647] transition-colors shrink-0">
                                                    {room.room_number.charAt(0)}
                                                </div>
                                                <span className="font-semibold text-[#0A2647] text-base tabular-nums">{room.room_number}</span>
                                            </div>
                                        </td>
                                        <td className="py-3.5 px-4 font-medium text-slate-700">
                                            {room.building || '-'}
                                        </td>
                                        <td className="py-3.5 px-4 font-medium text-slate-700 tabular-nums">
                                            {room.floor ? `ชั้น ${room.floor}` : '-'}
                                        </td>
                                        {/* คอลัมน์: ประเภทห้อง */}
                                        <td className="py-3.5 px-4">
                                            <span className="inline-flex items-center bg-slate-50 text-slate-700 border border-slate-200/80 text-xs px-2.5 py-1 rounded-md font-medium">
                                                {room.room_type || '-'}
                                            </span>
                                        </td>

                                        {/* คอลัมน์: ประเภทครัว */}
                                        <td className="py-3.5 px-4">
                                            <span className="inline-flex items-center bg-amber-50/80 text-amber-800 border border-amber-200/70 text-xs px-2.5 py-1 rounded-md font-medium">
                                                {room.kitchen_type || 'ไม่ระบุ'}
                                            </span>
                                        </td>

                                        {/* คอลัมน์: ทิศ / วิว */}
                                        <td className="py-3.5 px-4">
                                            {room.view_direction ? (
                                                <span className="inline-flex items-center bg-sky-50/80 text-sky-800 border border-sky-200/70 text-xs px-2.5 py-1 rounded-md font-medium">
                                                    {room.view_direction}
                                                </span>
                                            ) : (
                                                <span className="text-slate-400 text-xs">ไม่ได้ระบุทิศ</span>
                                            )}
                                        </td>

                                        {/* คอลัมน์: ผู้เช่าปัจจุบัน */}
                                        <td className="py-3.5 px-4">
                                            {currentContracts.length > 0 ? (
                                                <div className="flex flex-col gap-1.5">
                                                    {currentContracts.map(c => {
                                                        const startDate =
                                                            (c.main_room_id === room.id ? (c.main_start_date || c.contract_start_date) : null) ||
                                                            (c.temp_room_id === room.id ? c.temp_start_date : null) ||
                                                            (c.move_to_room_id === room.id ? c.move_start_date : null) ||
                                                            c.contract_start_date;
                                                        const endDate =
                                                            (c.main_room_id === room.id ? (c.main_end_date || c.contract_end_date) : null) ||
                                                            (c.temp_room_id === room.id ? c.temp_end_date : null) ||
                                                            (c.move_to_room_id === room.id ? c.move_end_date : null) ||
                                                            c.contract_end_date;
                                                        return (
                                                            <div key={c.id} className="flex flex-col gap-0.5">
                                                                <span className="inline-flex items-center gap-1.5 bg-emerald-50/80 text-emerald-800 border border-emerald-200/70 text-xs px-2.5 py-1 rounded-md font-medium w-fit">
                                                                    {c.tenant_name}
                                                                </span>
                                                                {(startDate || endDate) && (
                                                                    <span className="text-xs text-slate-500 tabular-nums pl-0.5">
                                                                        {formatDate(startDate)} → {formatDate(endDate)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <span className="text-slate-400 text-xs">ว่าง</span>
                                            )}
                                        </td>

                                        {/* คอลัมน์: ผู้เช่าที่จะเข้า (Incoming) */}
                                        <td className="py-3.5 px-4">
                                            {incomingContracts.length > 0 ? (
                                                <div className="flex flex-col gap-1.5">
                                                    {incomingContracts.map(c => {
                                                        const startDate =
                                                            (c.main_room_id === room.id ? (c.main_start_date || c.contract_start_date) : null) ||
                                                            (c.temp_room_id === room.id ? c.temp_start_date : null) ||
                                                            (c.move_to_room_id === room.id ? c.move_start_date : null) ||
                                                            c.contract_start_date;
                                                        const endDate =
                                                            (c.main_room_id === room.id ? (c.main_end_date || c.contract_end_date) : null) ||
                                                            (c.temp_room_id === room.id ? c.temp_end_date : null) ||
                                                            (c.move_to_room_id === room.id ? c.move_end_date : null) ||
                                                            c.contract_end_date;
                                                        return (
                                                            <div key={c.id} className="flex flex-col gap-0.5">
                                                                <span className="inline-flex items-center gap-1.5 bg-sky-50/80 text-sky-800 border border-sky-200/70 text-xs px-2.5 py-1 rounded-md font-medium w-fit">
                                                                    {c.tenant_name}
                                                                </span>
                                                                {(startDate || endDate) && (
                                                                    <span className="text-xs text-slate-500 tabular-nums pl-0.5">
                                                                        {formatDate(startDate)} → {formatDate(endDate)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <span className="text-slate-400 text-xs">-</span>
                                            )}
                                        </td>

                                        <td className="py-3.5 px-4 pr-6 text-right">
                                            {userCanEdit && (
                                            <div className="inline-flex items-center gap-1">
                                                <button onClick={() => handleOpenModal(room)} className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-[#0A2647] transition-colors cursor-pointer" title="แก้ไข" aria-label={`แก้ไขห้อง ${room.room_number}`}>
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125" /></svg>
                                                </button>
                                                <button onClick={() => handleDelete(room.id, room.room_number)} className="p-2 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer" title="ลบ" aria-label={`ลบห้อง ${room.room_number}`}>
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
                                                </button>
                                            </div>
                                            )}
                                        </td>
                                    </tr>
                                    );
                                })}
                                {filteredRooms.length === 0 && (
                                    <tr>
                                        <td colSpan={9} className="p-12 text-center">
                                            <div className="flex flex-col items-center text-slate-400">
                                                <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200/70 text-slate-400 flex items-center justify-center mb-3">
                                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 21h19.5m-18-18v18m10.5-18v18m6-13.5V21M6.75 6.75h.75m-.75 3h.75m-.75 3h.75m3-6h.75m-.75 3h.75m-.75 3h.75M6.75 21v-3.375c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21M3 3h12m-.75 4.5H21" />
                                                    </svg>
                                                </div>
                                                <p className="font-medium text-sm text-slate-700">
                                                    {rooms.length === 0 ? 'ยังไม่มีข้อมูลห้องพัก' : 'ไม่พบห้องพักตามตัวกรองที่เลือก'}
                                                </p>
                                                {rooms.length === 0 && (
                                                    <p className="text-xs mt-1 text-slate-400">กดปุ่ม &ldquo;เพิ่มห้องพักใหม่&rdquo; ด้านบนเพื่อเริ่มต้น</p>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Modal Form */}
            {isModalOpen && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-lg overflow-hidden shadow-lg border border-slate-200">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <h2 className="text-base font-semibold text-[#0A2647] flex items-center gap-2.5">
                                <span className="w-8 h-8 rounded-lg bg-white border border-slate-200 text-[#0A2647] flex items-center justify-center">
                                    {editId ? (
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125" />
                                        </svg>
                                    ) : (
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                                        </svg>
                                    )}
                                </span>
                                {editId ? `แก้ไขห้องพัก ${formData.room_number}` : 'เพิ่มห้องพักใหม่'}
                            </h2>
                            <button
                                onClick={() => setIsModalOpen(false)}
                                aria-label="ปิดหน้าต่าง"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>

                        <form onSubmit={handleSubmit} className="p-6 space-y-5">
                            <div className="grid grid-cols-2 gap-4">
                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">
                                        หมายเลขห้อง <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="text"
                                        required
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors placeholder:text-slate-400"
                                        value={formData.room_number}
                                        onChange={(e) => setFormData({ ...formData, room_number: e.target.value })}
                                        placeholder="เช่น L201, S205"
                                    />
                                    <p className="text-xs text-slate-500 mt-1.5 flex items-center gap-1.5">
                                        <svg className="w-3.5 h-3.5 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" />
                                        </svg>
                                        ระบบจะคำนวณและบันทึก &ldquo;ชั้น&rdquo; ให้อัตโนมัติจากหมายเลขห้อง
                                    </p>
                                </div>
                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ประเภทห้อง</label>
                                    <select
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors cursor-pointer"
                                        value={formData.room_type}
                                        onChange={(e) => setFormData({ ...formData, room_type: e.target.value })}
                                    >
                                        <option value="One Bedroom">One Bedroom</option>
                                        <option value="One Bedroom Exclusive">One Bedroom Exclusive</option>
                                        <option value="Triple Bedroom">Triple Bedroom</option>
                                        <option value="One Bedroom Suite">One Bedroom Suite</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ประเภทครัว</label>
                                    <select
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                                        value={formData.kitchen_type}
                                        onChange={(e) => setFormData({ ...formData, kitchen_type: e.target.value })}
                                    >
                                        {strictKitchenTypes.includes(formData.room_type) ? (
                                            <option value="ครัวหลัง">ครัวหลัง</option>
                                        ) : (
                                            <>
                                                <option value="ครัวหน้า">ครัวหน้า</option>
                                                <option value="ครัวหลัง">ครัวหลัง</option>
                                            </>
                                        )}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ทิศ / วิว</label>
                                    <select
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors cursor-pointer"
                                        value={formData.view_direction}
                                        onChange={(e) => setFormData({ ...formData, view_direction: e.target.value })}
                                    >
                                        <option value="ทิศตะวันออก">ทิศตะวันออก</option>
                                        <option value="ทิศตะวันตก">ทิศตะวันตก</option>
                                    </select>
                                </div>
                            </div>

                            <div className="flex gap-3 pt-4 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setIsModalOpen(false)}
                                    className="flex-1 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                                >
                                    ยกเลิก
                                </button>
                                <button
                                    type="submit"
                                    className="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-[#0A2647] hover:bg-[#133863] rounded-lg transition-colors cursor-pointer"
                                >
                                    {editId ? 'บันทึกการเปลี่ยนแปลง' : 'ยืนยันเพิ่มห้อง'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}