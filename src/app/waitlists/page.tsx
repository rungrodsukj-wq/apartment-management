// src/app/waitlists/page.tsx
'use client';

import { useState, useEffect, useMemo, Suspense } from 'react';
import { supabase } from '../../lib/supabase';
import { formatLocalYYYYMMDD } from '../../lib/date';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '../../context/AuthContext';
import { canEditPage, canDeletePage } from '../../lib/permissions';
import { logAudit, describeChanges } from '../../lib/audit';

interface Waitlist {
    id: string;
    name: string;
    room_type: string;
    kitchen_type: string;
    building?: string | null;
    floor?: number | null;
    view_preference: string;
    start_date: string;
    end_date: string;
    special_request: string;
    allocation_note?: string;
    bed_size: string; 
    preferred_floors: number[]; 
    monthly_rent?: number; 
    status?: string;
    contract_id?: string | null;
    queue_number?: number;
}

function WaitlistsPageContent() {
    const { profile } = useAuth();
    const isEditable = canEditPage(profile, 'waitlists');
    const canDelete = canDeletePage(profile, 'waitlists');

    const router = useRouter();
    const [items, setItems] = useState<Waitlist[]>([]);
    const [loading, setLoading] = useState(true);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [filterBuilding, setFilterBuilding] = useState('');
    const [filterFloor, setFilterFloor] = useState('');
    const [filterRoomType, setFilterRoomType] = useState('');
    const [filterKitchen, setFilterKitchen] = useState('');
    const [filterView, setFilterView] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [startDate, setStartDate] = useState<string | null>(null);
    // runtime detection: some deployments schemas may omit `contract_id` on `waitlists`
    const [waitlistsHasContractId, setWaitlistsHasContractId] = useState<boolean | null>(null);

    const [formData, setFormData] = useState({
        name: '',
        room_type: 'One Bedroom',
        kitchen_type: 'ครัวหลัง',
        view_preference: 'ทิศตะวันออก',
        bed_size: '3.5 ฟุต', 
        preferred_floors: [] as number[], 
        start_date: '',
        end_date: '',
        special_request: '',
        monthly_rent: '' as string | number
    });

    const searchParams = useSearchParams();

    useEffect(() => {
        fetchWaitlist();
    }, []);

    useEffect(() => {
        if (isEditable && searchParams.get('quickAction') === 'newWaitlist') {
            const tenantName = searchParams.get('tenantName');
            const contractId = searchParams.get('contractId');
            
            const initializeForm = async () => {
                let newData = { 
                    name: '', 
                    room_type: 'One Bedroom',
                    kitchen_type: 'ครัวหลัง', 
                    view_preference: 'ทิศตะวันออก',
                    bed_size: '3.5 ฟุต', 
                    preferred_floors: [],
                    start_date: '', 
                    end_date: '', 
                    special_request: '',
                    monthly_rent: ''
                };
                
                if (tenantName) {
                    newData.name = decodeURIComponent(tenantName);
                }
                
                if (contractId) {
                    const { data: contractData } = await supabase
                        .from('contracts')
                        .select('*')
                        .eq('id', contractId)
                        .single();
                    
                    if (contractData?.contract_end_date) {
                        const [ey, em, ed] = contractData.contract_end_date.split('-').map(Number);
                        const startDate = new Date(ey, em - 1, ed);
                        startDate.setDate(startDate.getDate() + 1);
                        const startDateStr = formatLocalYYYYMMDD(startDate);
                        
                        const calcEndDate = new Date(startDate.getFullYear() + 1, startDate.getMonth(), startDate.getDate());
                        calcEndDate.setDate(calcEndDate.getDate() - 1);
                        const endDateStr = formatLocalYYYYMMDD(calcEndDate);
                        
                        newData.start_date = startDateStr;
                        newData.end_date = endDateStr;
                    }
                }
                
                setEditingId(null);
                setFormData(newData);
                setIsModalOpen(true);
            };
            
            initializeForm();
        }
    }, [searchParams, isEditable]);

    // Detect whether the `waitlists` table has a `contract_id` column.
    useEffect(() => {
        let mounted = true;
        const check = async () => {
            try {
                const { error } = await supabase.from('waitlists').select('contract_id').limit(1);
                if (!mounted) return;
                if (error) {
                    const msg = String(error.message || '').toLowerCase();
                    if (msg.includes('does not exist') || msg.includes('could not find') || msg.includes('schema cache') || msg.includes('column')) {
                        setWaitlistsHasContractId(false);
                    } else {
                        // unexpected error — assume column exists to avoid hiding other problems
                        console.warn('Unexpected error checking waitlists.contract_id:', error);
                        setWaitlistsHasContractId(true);
                    }
                } else {
                    setWaitlistsHasContractId(true);
                }
            } catch (e) {
                console.warn('Failed to check waitlists.contract_id presence', e);
                if (mounted) setWaitlistsHasContractId(false);
            }
        };
        check();
        return () => { mounted = false; };
    }, []);

    const calculateEndDate = (startDate: string) => {
        if (!startDate) return '';
        const start = new Date(startDate);
        const end = new Date(start);
        end.setFullYear(start.getFullYear() + 1);
        end.setDate(end.getDate() - 1);
        return end.toISOString().split('T')[0];
    };

    const handleStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const selectedDate = e.target.value;
        if (!selectedDate) return;

        const [year, month] = selectedDate.split('-');
        const forcedStart = `${year}-${month}-01`;

        const newEnd = calculateEndDate(forcedStart);
        setFormData({ ...formData, start_date: forcedStart, end_date: newEnd });
    };

    const handleRoomTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
        const newType = e.target.value;
        let newKitchenType = formData.kitchen_type;
        
        if (['One Bedroom', 'Triple Bedroom', 'One Bedroom Suite'].includes(newType)) {
            newKitchenType = 'ครัวหลัง';
        }

        let newView = formData.view_preference;
        if (newType === 'One Bedroom') {
            newView = 'ทิศตะวันออก';
        } else if (newType === 'Triple Bedroom') {
            newView = newView || 'ทิศตะวันตก';
        } else {
            newView = newView || 'ทิศตะวันออก';
        }

        setFormData({
            ...formData,
            room_type: newType,
            kitchen_type: newKitchenType,
            view_preference: newView
        });
    };

    const handleFloorToggle = (floor: number) => {
        setFormData(prev => {
            const currentFloors = prev.preferred_floors || [];
            const newFloors = currentFloors.includes(floor)
                ? currentFloors.filter(f => f !== floor)
                : [...currentFloors, floor].sort((a, b) => a - b);

            return { ...prev, preferred_floors: newFloors };
        });
    };

    const allFloors = [2, 3, 4, 5, 6, 7];
    const isAllSelected = formData.preferred_floors.length === allFloors.length;

    const handleSelectAllFloors = () => {
        setFormData(prev => ({
            ...prev,
            preferred_floors: isAllSelected ? [] : [...allFloors]
        }));
    };

    async function fetchWaitlist() {
        setLoading(true);
        const { data } = await supabase
            .from('waitlists')
            .select('*')
            .order('created_at', { ascending: true });

        if (data) {
            const dataWithQueue = data.map((item: any, index: number) => ({
                ...item,
                queue_number: index + 1
            }));

            const activeItems = dataWithQueue.filter((item: any) => item.status !== 'จัดสรรห้องแล้ว');
            setItems(activeItems);
        }
        setLoading(false);
    }

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingId(null);
        setFormData({
            name: '', room_type: 'One Bedroom',
            kitchen_type: 'ครัวหลัง', view_preference: 'ทิศตะวันออก',
            bed_size: '3.5 ฟุต', preferred_floors: [],
            start_date: '', end_date: '', special_request: '',
            monthly_rent: ''
        });
    };

    const handleAddNew = () => {
        setEditingId(null);
        setFormData({
            name: '', 
            room_type: 'One Bedroom',
            kitchen_type: 'ครัวหลัง', 
            view_preference: 'ทิศตะวันออก',
            bed_size: '3.5 ฟุต', 
            preferred_floors: [],
            start_date: '', 
            end_date: '', 
            special_request: '',
            monthly_rent: ''
        });
        setIsModalOpen(true);
    };

    const handleEdit = (item: Waitlist) => {
        setEditingId(item.id);
        setFormData({
            name: item.name,
            room_type: item.room_type,
            kitchen_type: item.kitchen_type,
            view_preference: item.view_preference,
            bed_size: item.bed_size || '3.5 ฟุต',
            preferred_floors: item.preferred_floors || [],
            start_date: item.start_date,
            end_date: item.end_date,
            special_request: item.special_request || '',
            monthly_rent: item.monthly_rent !== undefined && item.monthly_rent !== null ? item.monthly_rent : ''
        });
        setIsModalOpen(true);
    };

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        const payload = {
            ...formData,
            monthly_rent: formData.monthly_rent !== '' ? Number(formData.monthly_rent) : null
        };

        if (editingId) {
            const { error } = await supabase.from('waitlists').update(payload).eq('id', editingId);
            if (error) {
                alert(`เกิดข้อผิดพลาด: ${error.message}`);
            } else {
                await logAudit(profile, 'waitlists', 'update', editingId, 'แก้ไขรายการจอง', describeChanges(payload));
                closeModal();
                fetchWaitlist();
            }
        } else {
            const contractId = searchParams.get('contractId');
            // Only attach `contract_id` if we've detected the column exists.
            if (contractId && waitlistsHasContractId === true) {
                (payload as any).contract_id = contractId;
            }
            const { data, error } = await supabase.from('waitlists').insert([payload]).select('id');
            if (error) {
                alert('เกิดข้อผิดพลาดในการบันทึก: ' + error.message);
            } else {
                const newId = data?.[0]?.id ?? null;
                if (newId) await logAudit(profile, 'waitlists', 'create', newId, 'เพิ่มรายการจอง', payload);
                if (contractId) {
                    try {
                        const { data: existing } = await supabase.from('renewal_intentions').select('*').eq('contract_id', contractId).limit(1);
                        const today = new Date();
                        const surveyMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;

                        if (existing && existing.length > 0) {
                            const upd = { intention: 'renew_no_room', note: existing[0].note ?? '', updated_at: new Date().toISOString() };
                            const { error: upErr } = await supabase.from('renewal_intentions').update(upd).eq('id', existing[0].id);
                            if (!upErr) await logAudit(profile, 'renewal_intentions', 'update', existing[0].id, 'อัปเดตความตั้งใจเป็น renew_no_room (หลังเพิ่ม waitlist)', describeChanges(upd));
                        } else {
                            const rec = { contract_id: contractId, room_id: null, tenant_name: payload.name, intention: 'renew_no_room', survey_month: surveyMonth, note: '' };
                            const { data: ins, error: insErr } = await supabase.from('renewal_intentions').insert([rec]).select('id');
                            const newIntId = ins?.[0]?.id ?? null;
                            if (!insErr && newIntId) await logAudit(profile, 'renewal_intentions', 'create', newIntId, 'เพิ่มความตั้งใจเป็น renew_no_room (หลังเพิ่ม waitlist)', rec);
                        }
                    } catch (e) {
                        console.warn('Failed to upsert renewal intention after waitlist create', e);
                    }
                }

                closeModal();
                fetchWaitlist();
            }
        }
    }

    async function deleteItem(id: string) {
        if (!canDelete) {
            alert('คุณไม่มีสิทธิ์ลบรายการนี้');
            return;
        }

        if (confirm('ยืนยันการลบรายการจองนี้?')) {
            const itemToDelete = items.find(item => item.id === id);
            
            const { error } = await supabase.from('waitlists').delete().eq('id', id);
            if (!error) {
                let parentContractId = itemToDelete?.contract_id;
                
                if (!parentContractId && itemToDelete?.name) {
                    const { data: intentData } = await supabase
                        .from('renewal_intentions')
                        .select('contract_id')
                        .eq('tenant_name', itemToDelete.name)
                        .eq('intention', 'renew_no_room')
                        .limit(1);
                    if (intentData && intentData.length > 0) {
                        parentContractId = intentData[0].contract_id;
                    }
                }

                if (parentContractId) {
                    const { error: revertErr } = await supabase
                        .from('renewal_intentions')
                        .update({ intention: 'pending', updated_at: new Date().toISOString() })
                        .eq('contract_id', parentContractId);
                    if (revertErr) {
                        console.warn('Failed to revert parent contract renewal intention:', revertErr);
                    } else {
                        await logAudit(profile, 'renewal_intentions', 'update', parentContractId, 'รีเซ็ตสถานะกลับเป็นรอตอบกลับ (เนื่องจากรายการจองถูกลบ)', { intention: 'pending' });
                    }
                }

                await logAudit(profile, 'waitlists', 'delete', id, 'ลบรายการจอง', null);
                fetchWaitlist();
            } else {
                alert('ไม่สามารถลบรายการได้: ' + error.message);
            }
        }
    }

    const uniqueBuildings = useMemo(
        () => Array.from(new Set(items.map(item => item.building || '').filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
        [items]
    );

    const uniqueFloors = useMemo(
        () => Array.from(new Set(items.map(item => item.floor).filter((f): f is number => f !== null && f !== undefined))).sort((a, b) => Number(a) - Number(b)),
        [items]
    );

    const uniqueRoomTypes = useMemo(
        () => Array.from(new Set(items.map(item => item.room_type).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [items]
    );

    const uniqueKitchens = useMemo(
        () => Array.from(new Set(items.map(item => item.kitchen_type).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [items]
    );

    const uniqueViews = useMemo(
        () => Array.from(new Set(items.map(item => item.view_preference).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [items]
    );

    const filteredItems = useMemo(() => {
        return items.filter(item => {
            if (searchQuery.trim()) {
                const term = searchQuery.trim().toLowerCase();
                const nameMatches = item.name?.toLowerCase().includes(term);
                const queueMatches = item.queue_number !== undefined && item.queue_number !== null && String(item.queue_number).includes(term);
                if (!nameMatches && !queueMatches) return false;
            }

            if (startDate) {
                if (!item.start_date) return false;
                const s = new Date(item.start_date);
                s.setHours(0,0,0,0);
                const target = new Date(startDate);
                target.setHours(0,0,0,0);
                if (s.getTime() !== target.getTime()) return false;
            }

            if (filterBuilding && item.building !== filterBuilding) return false;
            if (filterFloor && String(item.floor ?? '') !== filterFloor) return false;
            if (filterRoomType && item.room_type !== filterRoomType) return false;
            if (filterKitchen && item.kitchen_type !== filterKitchen) return false;
            if (filterView && item.view_preference !== filterView) return false;

            return true;
        });
    }, [items, searchQuery, startDate, filterBuilding, filterFloor, filterRoomType, filterKitchen, filterView]);

    const isKitchenDisabled = ['One Bedroom', 'Triple Bedroom', 'One Bedroom Suite'].includes(formData.room_type);
    const isViewDisabled = formData.room_type === 'One Bedroom';

    const formatDateTH = (dateStr?: string | null) => {
        if (!dateStr) return '-';
        const date = new Date(dateStr);
        if (Number.isNaN(date.getTime())) return '-';
        return new Intl.DateTimeFormat('th-TH-u-ca-buddhist', {
            day: 'numeric',
            month: 'short',
            year: 'numeric'
        }).format(date);
    };

    const formatDateDMY = (dateStr?: string | null) => {
        if (!dateStr) return '-';
        const d = new Date(dateStr);
        if (Number.isNaN(d.getTime())) return '-';
        return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
    };

    return (
        <div className="min-h-full flex flex-col bg-transparent" style={{ fontFamily: "'K2D', sans-serif" }}>
            {/* Content Area */}
            <div className="flex-1 p-8 md:p-10">
                <div className="flex justify-between items-end mb-8">
                
                    {isEditable && (
                        <button onClick={handleAddNew} className="bg-[#4F81FF] hover:bg-[#3D6CE5] text-white px-6 py-3 rounded-2xl font-medium shadow-lg shadow-blue-500/25 flex items-center gap-2 transition-all active:scale-95">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4"></path></svg>
                            เพิ่มรายการจอง
                        </button>
                    )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mb-8">
                    <div className="bg-white rounded-3xl p-6 shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)] border border-slate-50 flex items-center gap-5">
                        <div className="w-14 h-14 bg-blue-50 text-[#4F81FF] rounded-2xl flex items-center justify-center shadow-inner">
                            <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"></path></svg>
                        </div>
                        <div>
                            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">คิวรอจัดสรร</p>
                            <p className="text-2xl font-bold text-[#0A2647]">{filteredItems.length} <span className="text-sm font-medium text-slate-500">รายการ</span></p>
                        </div>
                    </div>
                </div>

                <h2 className="text-lg font-bold text-[#0A2647] mb-4">รายการล่าสุด</h2>

                <div className="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm grid grid-cols-1 lg:grid-cols-[repeat(6,minmax(0,1fr))] gap-3 mb-6 items-center">
                    <div className="flex items-center gap-3 col-span-2 lg:col-span-2">
                        <label className="text-sm font-bold text-slate-600 whitespace-nowrap">ประเภทห้อง</label>
                        <select value={filterRoomType} onChange={(e) => setFilterRoomType(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 outline-none w-full cursor-pointer focus:ring-2 focus:ring-[#4F81FF]/50 transition-all">
                            <option value="">ทุกประเภทห้อง</option>
                            {uniqueRoomTypes.map((type, i) => (
                                <option key={i} value={type}>{type}</option>
                            ))}
                        </select>
                    </div>
                    <div className="flex items-center gap-3 col-span-1 lg:col-span-1">
                        <label className="text-sm font-bold text-slate-600">ครัว</label>
                        <select value={filterKitchen} onChange={(e) => setFilterKitchen(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 outline-none w-full cursor-pointer focus:ring-2 focus:ring-[#4F81FF]/50 transition-all">
                            <option value="">ทุกประเภทครัว</option>
                            {uniqueKitchens.map((kitchen, i) => (
                                <option key={i} value={kitchen}>{kitchen}</option>
                            ))}
                        </select>
                    </div>
                    <div className="flex items-center gap-3 col-span-1 lg:col-span-1">
                        <label className="text-sm font-bold text-slate-600">ทิศ</label>
                        <select value={filterView} onChange={(e) => setFilterView(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 outline-none w-full cursor-pointer focus:ring-2 focus:ring-[#4F81FF]/50 transition-all">
                            <option value="">ทุกทิศ (View)</option>
                            {uniqueViews.map((view, i) => (
                                <option key={i} value={view}>{view}</option>
                            ))}
                        </select>
                    </div>
                </div>

                <div className="bg-white rounded-2xl p-2 border border-slate-100 shadow-sm flex flex-col md:flex-row items-start md:items-center gap-4 mb-6">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 flex-1 w-full">
                        <label className="text-sm font-bold text-slate-600 whitespace-nowrap">ค้นหา</label>
                        <input
                            type="text"
                            className="w-full sm:max-w-sm bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#4F81FF]/50 focus:bg-white transition-all"
                            placeholder="ค้นหาชื่อหรือเลขคิว"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>

                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                        <label className="text-sm font-bold text-slate-600 whitespace-nowrap">วันที่เริ่มสัญญา</label>
                        <input
                            type="date"
                            className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#4F81FF]/50 transition-all cursor-pointer"
                            value={startDate ?? ''}
                            onChange={e => {
                                const v = e.target.value;
                                if (!v) return setStartDate(null);
                                const [y, m] = v.split('-');
                                setStartDate(`${y}-${m}-01`);
                            }}
                        />
                        <button
                            type="button"
                            onClick={() => { setStartDate(null); }}
                            className="bg-white text-slate-600 hover:text-slate-800 hover:bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-sm transition-colors font-medium"
                        >ล้าง</button>
                    </div>

                    <div className="ml-auto text-sm text-slate-500 font-medium">
                        {startDate ? formatDateDMY(startDate) : 'ยังไม่เลือกวันที่'}
                    </div>
                </div>

                {loading ? (
                    <div className="flex justify-center p-20"><div className="animate-spin rounded-full h-10 w-10 border-b-4 border-[#4F81FF]"></div></div>
                ) : (
                    <div className="flex flex-col gap-3">
                        {filteredItems.map((item) => (
                            <div key={item.id} className="bg-white rounded-2xl p-4 md:p-5 flex flex-col md:flex-row md:items-center gap-4 md:gap-6 shadow-[0_2px_15px_-3px_rgba(0,0,0,0.03)] hover:shadow-[0_8px_25px_-5px_rgba(0,0,0,0.06)] border border-slate-100 transition-all group">

                                <div className="w-12 h-12 rounded-2xl bg-[#4F81FF]/10 text-[#4F81FF] flex items-center justify-center shrink-0 font-bold text-lg hidden md:flex">
                                    {item.queue_number}
                                </div>

                                <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                                    <div className="md:col-span-3">
                                        <h3 className="text-base font-bold text-slate-800">{item.name}</h3>
                                        {item.special_request ? (
                                            <span className="flex items-start text-xs text-amber-500 font-bold mt-1 whitespace-normal break-words">
                                                {/* เพิ่ม shrink-0 เพื่อไม่ให้ไอคอนโดนบีบเบี้ยวเวลาข้อความยาว */}
                                                <svg className="w-3.5 h-3.5 mr-1 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"></path>
                                                </svg>
                                                <span>{item.special_request}</span>
                                            </span>
                                        ) : (
                                            <span className="text-xs text-slate-400 font-medium block mt-0.5">ไม่มีรีเควสพิเศษ</span>
                                        )}
                                    </div>

                                    <div className="md:col-span-4 flex flex-wrap gap-2">
                                        <span className="inline-flex items-center bg-violet-50 text-violet-600 border border-violet-200/60 text-xs px-3 py-1.5 rounded-lg font-bold">
                                            <svg className="w-3.5 h-3.5 mr-1.5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"></path></svg>
                                            {item.room_type}
                                        </span>
                                        <span className="inline-flex items-center bg-amber-50 text-amber-600 border border-amber-200/60 text-xs px-3 py-1.5 rounded-lg font-bold">
                                            <svg className="w-3.5 h-3.5 mr-1.5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z"></path></svg>
                                            {item.kitchen_type}
                                        </span>
                                        {item.view_preference && (
                                            <span className="inline-flex items-center bg-sky-50 text-sky-600 border border-sky-200/60 text-xs px-3 py-1.5 rounded-lg font-bold">
                                                <svg className="w-3.5 h-3.5 mr-1.5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"></path></svg>
                                                {item.view_preference}
                                            </span>
                                        )}
                                        {item.bed_size && (
                                            <span className="inline-flex items-center bg-teal-50 text-teal-600 border border-teal-200/60 text-xs px-3 py-1.5 rounded-lg font-bold">
                                                <svg className="w-3.5 h-3.5 mr-1.5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 3v4M3 11h18M3 15h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
                                                เตียง {item.bed_size}
                                            </span>
                                        )}
                                        {item.preferred_floors && item.preferred_floors.length > 0 && (
                                            <span className="inline-flex items-center bg-rose-50 text-rose-600 border border-rose-200/60 text-xs px-3 py-1.5 rounded-lg font-bold">
                                                <svg className="w-3.5 h-3.5 mr-1.5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"></path></svg>
                                                ชั้น {item.preferred_floors.join(', ')}
                                            </span>
                                        )}
                                    </div>

                                    <div className="md:col-span-2">
                                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">ค่าเช่าต่อเดือน</p>
                                        <span className="text-xs font-extrabold text-[#4F81FF] bg-blue-50 border border-blue-100 px-3 py-1.5 rounded-lg inline-block">
                                            {item.monthly_rent ? `${item.monthly_rent.toLocaleString('th-TH')} บาท` : '-'}
                                        </span>
                                    </div>

                                    <div className="md:col-span-3">
                                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">ระยะเวลาสัญญา</p>
                                        <p className="text-xs text-slate-700 font-semibold bg-slate-50 inline-block px-3 py-1.5 rounded-lg border border-slate-100">
                                            {formatDateTH(item.start_date)} - {formatDateTH(item.end_date)}
                                        </p>
                                    </div>
                                </div>

                                {isEditable && (
                                    <div className="flex flex-col gap-2 md:pl-6 md:border-l border-slate-100 pt-3 md:pt-0 border-t md:border-t-0 mt-3 md:mt-0">
                                        {item.allocation_note && (
                                            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-semibold text-amber-800 leading-relaxed">
                                                {item.allocation_note}
                                            </div>
                                        )}
                                        <div className="flex items-center gap-2">
                                            <button onClick={() => handleEdit(item)} className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-[#4F81FF] transition-colors" title="แก้ไข">
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"></path></svg>
                                            </button>
                                                {canDelete && (
                                                    <button onClick={() => deleteItem(item.id)} className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-red-500 transition-colors" title="ลบ">
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                                                    </button>
                                                )}
                                            
                                            <button onClick={() => router.push(`/allocate/${item.id}`)} className="bg-emerald-50 hover:bg-emerald-500 text-emerald-600 hover:text-white border border-emerald-200 hover:border-emerald-500 px-4 py-2 rounded-xl text-sm font-bold ml-2 transition-all flex items-center gap-2">
                                                จัดสรรห้อง <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 5l7 7m0 0l-7 7m7-7H3"></path></svg>
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                        {filteredItems.length === 0 && (
                            <div className="text-center py-20 text-slate-400 bg-white rounded-3xl border border-slate-100 shadow-sm flex flex-col items-center">
                                <div className="w-20 h-20 mb-4 bg-slate-50 text-slate-300 rounded-full flex items-center justify-center">
                                    <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"></path></svg>
                                </div>
                                <p className="font-bold text-lg text-slate-600">ยังไม่มีรายการจอง</p>
                                <p className="text-sm mt-1 font-medium">กดปุ่ม "เพิ่มรายการจอง" ด้านบนเพื่อเริ่มใช้งาน</p>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Modal Form */}
            {isModalOpen && (
                <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
                    <div className="bg-white rounded-[2rem] w-full max-w-2xl overflow-hidden shadow-2xl transform transition-all">
                        <div className="px-8 py-6 border-b border-slate-100 flex justify-between items-center">
                            <h2 className="text-xl font-bold text-[#0A2647]">
                                {editingId ? 'แก้ไขข้อมูลการจอง' : 'สร้างรายการจองใหม่'}
                            </h2>
                            <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 bg-slate-50 hover:bg-slate-100 w-8 h-8 rounded-full flex items-center justify-center transition-colors">
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                            </button>
                        </div>

                        <form onSubmit={handleSubmit} className="p-8 space-y-5 max-h-[80vh] overflow-y-auto">
                            <div className="grid grid-cols-2 gap-5">
                                <div className="col-span-2">
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ชื่อ-นามสกุล <span className="text-red-500">*</span></label>
                                    <input type="text" required className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all font-medium" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} placeholder="ระบุชื่อลูกค้า..." />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ประเภทห้อง</label>
                                    <select className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all cursor-pointer font-medium" value={formData.room_type} onChange={handleRoomTypeChange}>
                                        <option value="One Bedroom">One Bedroom</option>
                                        <option value="One Bedroom Exclusive">One Bedroom Exclusive</option>
                                        <option value="Triple Bedroom">Triple Bedroom</option>
                                        <option value="One Bedroom Suite">One Bedroom Suite</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ประเภทครัว</label>
                                    <select
                                        disabled={isKitchenDisabled}
                                        className={`w-full border border-slate-200 rounded-xl p-3.5 text-sm outline-none transition-all font-medium ${isKitchenDisabled ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-slate-50 text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white cursor-pointer'}`}
                                        value={formData.kitchen_type}
                                        onChange={(e) => setFormData({ ...formData, kitchen_type: e.target.value })}
                                    >
                                        <option value="ครัวหน้า">ครัวหน้า</option>
                                        <option value="ครัวหลัง">ครัวหลัง</option>
                                        <option value="ไม่ระบุ">ไม่ระบุ</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ขนาดเตียง</label>
                                    <select className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all cursor-pointer font-medium" value={formData.bed_size} onChange={(e) => setFormData({ ...formData, bed_size: e.target.value })}>
                                        <option value="3.5 ฟุต">3.5 ฟุต</option>
                                        <option value="7 ฟุต">7 ฟุต</option>
                                        <option value="ไม่ระบุ">ไม่ระบุ</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ทิศที่ต้องการ</label>
                                    {formData.room_type === 'One Bedroom' ? (
                                        <select disabled className="w-full bg-slate-100 text-slate-400 border border-slate-200 rounded-xl p-3.5 text-sm outline-none transition-all cursor-not-allowed font-medium" value="ทิศตะวันออก">
                                            <option value="ทิศตะวันออก">ทิศตะวันออก</option>
                                        </select>
                                    ) : (
                                        <select className="w-full bg-slate-50 text-slate-800 border border-slate-200 rounded-xl p-3.5 text-sm focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all cursor-pointer font-medium" value={formData.view_preference} onChange={(e) => setFormData({ ...formData, view_preference: e.target.value })}>
                                            <option value="ทิศตะวันออก">ทิศตะวันออก</option>
                                            <option value="ทิศตะวันตก">ทิศตะวันตก</option>
                                            <option value="ไม่ระบุ">ไม่ระบุ</option>
                                        </select>
                                    )}
                                </div>

                                <div className="col-span-2 bg-slate-50 border border-slate-200 rounded-xl p-4">
                                    <div className="flex items-center justify-between flex-wrap gap-3 mb-3">
                                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider">
                                            ชั้นที่ต้องการ (2-7) <span className="text-[10px] font-normal normal-case text-slate-400 ml-1">สามารถเลือกได้มากกว่า 1 ชั้น</span>
                                        </label>

                                        <label className="flex items-center gap-1.5 cursor-pointer group bg-white border border-slate-200 px-2.5 py-1 rounded-md hover:bg-slate-50 transition-all">
                                            <input
                                                type="checkbox"
                                                className="w-3.5 h-3.5 text-[#4F81FF] rounded border-slate-300 focus:ring-[#4F81FF] cursor-pointer"
                                                checked={isAllSelected}
                                                onChange={handleSelectAllFloors}
                                            />
                                            <span className={`text-[11px] font-bold ${isAllSelected ? 'text-[#4F81FF]' : 'text-slate-600'}`}>
                                                เลือกทั้งหมด
                                            </span>
                                        </label>
                                    </div>

                                    <div className="flex flex-wrap gap-3">
                                        {allFloors.map((floor) => (
                                            <label key={floor} className={`flex items-center gap-2 px-4 py-2 rounded-lg cursor-pointer transition-all border ${formData.preferred_floors.includes(floor) ? 'bg-blue-50 border-blue-200' : 'bg-white border-slate-200 hover:bg-slate-100'}`}>
                                                <input
                                                    type="checkbox"
                                                    className="w-4 h-4 text-[#4F81FF] rounded border-slate-300 focus:ring-[#4F81FF] cursor-pointer"
                                                    checked={formData.preferred_floors.includes(floor)}
                                                    onChange={() => handleFloorToggle(floor)}
                                                />
                                                <span className={`text-sm font-bold ${formData.preferred_floors.includes(floor) ? 'text-[#4F81FF]' : 'text-slate-600'}`}>
                                                    ชั้น {floor}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">เริ่มสัญญา (เริ่มวันที่ 1 เสมอ)</label>
                                    <input type="date" required className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all font-medium cursor-pointer" value={formData.start_date} onChange={handleStartDateChange} />
                                    <p className="mt-2 text-xs text-slate-500 font-medium">{formData.start_date ? formatDateTH(formData.start_date) : 'วันที่ไทยจะแสดงเมื่อเลือกวันเริ่มต้น'}</p>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">สิ้นสุดสัญญา (อัตโนมัติ 1 ปี)</label>
                                    <input type="date" required className="w-full bg-slate-100 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-500 outline-none cursor-not-allowed font-medium" value={formData.end_date} readOnly />
                                    <p className="mt-2 text-xs text-slate-500 font-medium">{formData.end_date ? formatDateTH(formData.end_date) : 'วันที่ไทยจะแสดงเมื่อวันเริ่มต้นถูกเลือกแล้ว'}</p>
                                </div>

                                <div className="col-span-2">
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ค่าเช่าต่อเดือน (บาท)</label>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all font-bold"
                                        value={
                                            formData.monthly_rent
                                                ? Number(formData.monthly_rent).toLocaleString("en-US")
                                                : ""
                                        }
                                        onChange={(e) => {
                                            const value = e.target.value.replace(/,/g, "").replace(/\D/g, "");

                                            setFormData({
                                                ...formData,
                                                monthly_rent: value,
                                            });
                                        }}
                                        placeholder="เช่น 17,000, 18,000..."
                                    />
                                </div>

                                <div className="col-span-2">
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">ความต้องการพิเศษอื่นๆ</label>
                                    <textarea rows={2} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#4F81FF]/50 focus:border-[#4F81FF] focus:bg-white outline-none transition-all resize-none font-medium" value={formData.special_request} onChange={(e) => setFormData({ ...formData, special_request: e.target.value })} placeholder="เช่น ใกล้บันไดหนีไฟ, ห้องมุม..." />
                                </div>
                            </div>

                            <div className="flex gap-4 pt-4 mt-2 border-t border-slate-100">
                                <button type="button" onClick={closeModal} className="flex-1 px-6 py-3.5 text-sm font-bold text-slate-600 bg-white border-2 border-slate-200 rounded-2xl hover:bg-slate-50 hover:border-slate-300 transition-all">ยกเลิก</button>
                                <button type="submit" className="flex-1 bg-[#4F81FF] hover:bg-[#3D6CE5] text-white px-6 py-3 rounded-2xl font-medium shadow-lg shadow-blue-500/25 flex items-center gap-2 justify-center transition-all active:scale-95">
                                    {editingId ? 'บันทึกการเปลี่ยนแปลง' : 'ยืนยันการเพิ่มคิว'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function WaitlistsPage() {
    return (
        <Suspense fallback={<div className="p-8 text-center text-slate-400">กำลังโหลดข้อมูล...</div>}>
            <WaitlistsPageContent />
        </Suspense>
    );
}