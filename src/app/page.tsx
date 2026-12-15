'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import Link from 'next/link';
import { supabase } from '../lib/supabase';

interface Room {
  id: string;
  room_number: string;
  room_type: string;
  kitchen_type: string;
  building?: string;
  floor?: number | string;
  view_direction?: string;
}

interface Contract {
  id: string;
  tenant_name: string;
  status: string;
  main_room_id: string;
  main_start_date: string;
  main_end_date: string;
  temp_room_id?: string;
  temp_start_date?: string;
  temp_end_date?: string;
  move_to_room_id?: string;
  move_start_date?: string;
  move_end_date?: string;
  contract_start_date?: string;
  contract_end_date?: string;
  actual_check_in_date?: string;
  monthly_rent?: number;
}

interface Block {
  type: 'MAIN' | 'TEMP' | 'MOVE';
  name: string;
  start: Date;
  end: Date;
  isCancelled?: boolean;
  contract: Contract;
}

const getDaysDiff = (start: Date, end: Date) => {
  const msPerDay = 1000 * 60 * 60 * 24;
  const d1 = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const d2 = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((d2.getTime() - d1.getTime()) / msPerDay);
};

export default function DashboardPage() {
  const [stats, setStats] = useState({ totalVacant: 0, frontKitchen: 0, backKitchen: 0 });
  const [waitlistCount, setWaitlistCount] = useState(0);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [allContracts, setAllContracts] = useState<Contract[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedBlockForDetail, setSelectedBlockForDetail] = useState<Block | null>(null);

  // Renewal intention for modal detail
  const [modalRenewalIntent, setModalRenewalIntent] = useState<string | null>(null);

  // State สำหรับตัวกรอง
  const [filterBuilding, setFilterBuilding] = useState('');
  const [filterFloor, setFilterFloor] = useState('');
  const [filterRoomType, setFilterRoomType] = useState('');
  const [filterKitchen, setFilterKitchen] = useState('');
  const [filterView, setFilterView] = useState('');
  const [filterGap, setFilterGap] = useState('');
  // Renewal filter: '', 'renew', 'not_renew', 'not_asked', 'pending', 'renew_no_room'
  const [filterRenewal, setFilterRenewal] = useState<string>('');
  const [roomSearch, setRoomSearch] = useState('');
  const [vacantMonth, setVacantMonth] = useState('');

  // Map of contractId -> intention string
  const [renewalIntentsMap, setRenewalIntentsMap] = useState<Record<string, string | null>>({});

  const [dayWidth, setDayWidth] = useState(3);

  const defaultStart = new Date();
  const defaultEnd = new Date();
  // Default custom range: start = today, end = today + 1 year
  defaultEnd.setFullYear(defaultEnd.getFullYear() + 1);

  const [searchStartDate, setSearchStartDate] = useState(defaultStart.toISOString().split('T')[0]);
  const [searchEndDate, setSearchEndDate] = useState(defaultEnd.toISOString().split('T')[0]);

  // States สำหรับโหมดตัวเลือกวันที่ (รายปี, รายเดือน, กำหนดเอง)
  const [filterMode, setFilterMode] = useState<'custom' | 'yearly' | 'monthly'>('yearly');
  const [startYear, setStartYear] = useState(new Date().getFullYear());
  const [endYear, setEndYear] = useState(new Date().getFullYear() + 1);
  const [selectedMonthStart, setSelectedMonthStart] = useState(new Date().getMonth() + 1);
  const [selectedYearStart, setSelectedYearStart] = useState(new Date().getFullYear());
  // For monthly default: start = current month this year, end = same month next year
  const [selectedMonthEnd, setSelectedMonthEnd] = useState(new Date().getMonth() + 1);
  const [selectedYearEnd, setSelectedYearEnd] = useState(new Date().getFullYear() + 1);

  // --- Virtual Scroll State ---
  const [scrollTop, setScrollTop] = useState(0);

  const handleStartYearChange = (year: number) => {
    setStartYear(year);
    if (year > endYear) {
      setEndYear(year);
    }
  };

  const handleEndYearChange = (year: number) => {
    setEndYear(year);
    if (year < startYear) {
      setStartYear(year);
    }
  };

  const handleMonthlyStartChange = (year: number, month: number) => {
    setSelectedYearStart(year);
    setSelectedMonthStart(month);
    if (year > selectedYearEnd || (year === selectedYearEnd && month > selectedMonthEnd)) {
      setSelectedYearEnd(year);
      setSelectedMonthEnd(month);
    }
  };

  const handleMonthlyEndChange = (year: number, month: number) => {
    setSelectedYearEnd(year);
    setSelectedMonthEnd(month);
    if (year < selectedYearStart || (year === selectedYearStart && month < selectedMonthStart)) {
      setSelectedYearStart(year);
      setSelectedMonthStart(month);
    }
  };

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);
  const startX = useRef(0);
  const scrollLeft = useRef(0);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      // 🌟 แก้ไข: แปลงเฉพาะ vertical scroll (deltaY) เป็นแนวนอนเมื่อกด Shift เท่านั้น
      // ปล่อย deltaX ทำงานตามปกติเพื่อรองรับความสมูทของ Trackpad MacBook หรือ Touchscreen
      if (e.shiftKey && e.deltaY !== 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const handleMouseDown = (e: React.MouseEvent) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isDragging.current = true;
    startX.current = e.pageX - el.offsetLeft;
    scrollLeft.current = el.scrollLeft;
    el.style.cursor = 'grabbing';
  };

  const handleMouseLeaveOrUp = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isDragging.current = false;
    el.style.cursor = 'grab';
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging.current) return;
    e.preventDefault();
    const el = scrollContainerRef.current;
    if (!el) return;
    const x = e.pageX - el.offsetLeft;
    const walk = (x - startX.current) * 1.5;
    el.scrollLeft = scrollLeft.current - walk;
  };

  useEffect(() => {
    const pad = (n: number) => String(n).padStart(2, '0');

    if (filterMode === 'yearly') {
      const start = `${startYear}-01-01`;
      const end = `${endYear}-12-31`;
      setSearchStartDate(start);
      setSearchEndDate(end);
    } else if (filterMode === 'monthly') {
      const start = `${selectedYearStart}-${pad(selectedMonthStart)}-01`;
      const endDay = new Date(selectedYearEnd, selectedMonthEnd, 0).getDate();
      const end = `${selectedYearEnd}-${pad(selectedMonthEnd)}-${pad(endDay)}`;
      setSearchStartDate(start);
      setSearchEndDate(end);
    }
  }, [filterMode, startYear, endYear, selectedMonthStart, selectedYearStart, selectedMonthEnd, selectedYearEnd]);

  useEffect(() => {
    fetchDashboardData();
  }, [searchStartDate, searchEndDate]);

  useEffect(() => {
    if (!selectedBlockForDetail) {
      setModalRenewalIntent(null);
      return;
    }

    const fetchIntent = async () => {
      try {
        const { data } = await supabase.from('renewal_intentions').select('*').eq('contract_id', selectedBlockForDetail.contract.id).limit(1);
        if (data && Array.isArray(data) && data.length > 0) setModalRenewalIntent((data[0] as any).intention || null);
        else setModalRenewalIntent(null);
      } catch (err) {
        setModalRenewalIntent(null);
      }
    };

    fetchIntent();
  }, [selectedBlockForDetail]);

  const isDateOverlapping = (start1: string, end1: string, start2: string, end2: string) => {
    if (!start1 || !end1 || !start2 || !end2) return false;
    return new Date(start1) < new Date(end2) && new Date(end1) > new Date(start2);
  };

  async function fetchDashboardData() {
    setLoading(true);
    const { data: roomsData } = await supabase.from('rooms').select('*').order('room_number');
    if (roomsData) setRooms(roomsData);

    const { data: contractsData } = await supabase.from('contracts').select('*');
    if (contractsData) setAllContracts(contractsData);

    // Fetch renewal intentions and build a map for quick lookup
    try {
      const { data: intents } = await supabase.from('renewal_intentions').select('contract_id,intention');
      const map: Record<string, string | null> = {};
      if (intents && Array.isArray(intents)) {
        intents.forEach((it: any) => {
          map[it.contract_id] = it.intention || null;
        });
      }
      setRenewalIntentsMap(map);
    } catch (err) {
      setRenewalIntentsMap({});
    }

    const occupiedRoomIds = new Set<string>();
    contractsData?.forEach(c => {
      const mainEnd = c.contract_end_date || c.main_end_date;
      const tempEnd = c.contract_end_date || c.temp_end_date;
      const moveEnd = c.contract_end_date || c.move_end_date;

      if (c.main_room_id && c.main_start_date && mainEnd && isDateOverlapping(c.main_start_date, mainEnd, searchStartDate, searchEndDate)) occupiedRoomIds.add(c.main_room_id);
      if (c.temp_room_id && c.temp_start_date && tempEnd && isDateOverlapping(c.temp_start_date, tempEnd, searchStartDate, searchEndDate)) occupiedRoomIds.add(c.temp_room_id);
      if (c.move_to_room_id && c.move_start_date && moveEnd && isDateOverlapping(c.move_start_date, moveEnd, searchStartDate, searchEndDate)) occupiedRoomIds.add(c.move_to_room_id);
    });

    if (roomsData) {
      const vacantRooms = roomsData.filter(r => !occupiedRoomIds.has(r.id));
      setStats({
        totalVacant: vacantRooms.length,
        frontKitchen: vacantRooms.filter(r => r.kitchen_type === 'ครัวหน้า').length,
        backKitchen: vacantRooms.filter(r => r.kitchen_type === 'ครัวหลัง').length,
      });
    }

    const { count } = await supabase.from('waitlists').select('*', { count: 'exact', head: true }).eq('status', 'รอเลือกห้อง');
    if (count !== null) setWaitlistCount(count);
    setLoading(false);
  }

  const uniqueBuildings = Array.from(new Set(rooms.map(r => r.building).filter(Boolean)));
  const uniqueFloors = Array.from(new Set(rooms.map(r => r.floor).filter(Boolean))).sort((a, b) => Number(a) - Number(b));
  const uniqueKitchens = Array.from(new Set(rooms.map(r => r.kitchen_type).filter(Boolean)));
  const orderedRoomTypes = [
    'One Bedroom',
    'One Bedroom Exclusive',
    'One Bedroom Suite',
    'Triple Bedroom'
  ];
  const uniqueRoomTypes = Array.from(new Set(rooms.map(r => r.room_type).filter(Boolean))).sort((a, b) => {
    const idxA = orderedRoomTypes.indexOf(a);
    const idxB = orderedRoomTypes.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });
  const uniqueViews = Array.from(new Set(rooms.map(r => r.view_direction).filter(Boolean)));

  const filteredRooms = rooms.filter(room => {
    const matchBuilding = filterBuilding === '' || room.building === filterBuilding;
    const matchFloor = filterFloor === '' || String(room.floor || '') === filterFloor;
    const matchRoomType = filterRoomType === '' || room.room_type === filterRoomType;
    const matchKitchen = filterKitchen === '' || room.kitchen_type === filterKitchen;
    const matchView = filterView === '' || room.view_direction === filterView;
    const q = roomSearch.trim().toLowerCase();
    const matchSearch = q === '' || (room.room_number && String(room.room_number).toLowerCase().includes(q)) || allContracts.some(c => (
      (c.main_room_id === room.id || c.temp_room_id === room.id || c.move_to_room_id === room.id) && c.tenant_name && c.tenant_name.toLowerCase().includes(q)
    ));
    return matchBuilding && matchFloor && matchRoomType && matchKitchen && matchView && matchSearch;
  });

  const occupancyData = useMemo(() => {
    const start = new Date(searchStartDate);
    const end = new Date(searchEndDate);
    const data: { monthLabel: string; occupiedRooms: number; bookingCount: number; totalRooms: number; occupancyRate: number; bookingRate: number }[] = [];
    const totalRoomsCount = rooms.length;

    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) {
      return data;
    }

    let curMonth = new Date(start.getFullYear(), start.getMonth(), 1);
    while (curMonth <= end) {
      const year = curMonth.getFullYear();
      const month = curMonth.getMonth();
      const monthStart = new Date(year, month, 1);
      const monthEnd = new Date(year, month + 1, 0);
      const monthLabel = curMonth.toLocaleDateString('th-TH', { month: 'short', year: '2-digit' });

      const occupiedRooms = new Set<string>();
      const bookedRooms = new Set<string>();

      allContracts.forEach(c => {
        if (c.status === 'cancelled' && !c.contract_end_date) return;

        const cancelledEnd = c.status === 'cancelled' ? c.contract_end_date : null;

        if (c.main_room_id && c.main_start_date) {
          const startBlock = new Date(c.main_start_date);
          const endBlock = new Date(cancelledEnd || c.main_end_date);
          if (startBlock <= monthEnd && endBlock >= monthStart) {
            occupiedRooms.add(c.main_room_id);
          }
          if (startBlock >= monthStart && startBlock <= monthEnd) {
            bookedRooms.add(c.main_room_id);
          }
        }
        if (c.temp_room_id && c.temp_start_date && c.temp_end_date) {
          const startBlock = new Date(c.temp_start_date);
          const endBlock = new Date(cancelledEnd || c.temp_end_date);
          if (startBlock <= monthEnd && endBlock >= monthStart) {
            occupiedRooms.add(c.temp_room_id);
          }
          if (startBlock >= monthStart && startBlock <= monthEnd) {
            bookedRooms.add(c.temp_room_id);
          }
        }
        if (c.move_to_room_id && c.move_start_date && c.move_end_date) {
          const startBlock = new Date(c.move_start_date);
          const endBlock = new Date(cancelledEnd || c.move_end_date);
          if (startBlock <= monthEnd && endBlock >= monthStart) {
            occupiedRooms.add(c.move_to_room_id);
          }
          if (startBlock >= monthStart && startBlock <= monthEnd) {
            bookedRooms.add(c.move_to_room_id);
          }
        }
      });

      const occupiedRoomsCount = occupiedRooms.size;
      const bookingCount = bookedRooms.size;
      const occupancyRate = totalRoomsCount > 0 ? (occupiedRoomsCount / totalRoomsCount) * 100 : 0;
      const bookingRate = totalRoomsCount > 0 ? (bookingCount / totalRoomsCount) * 100 : 0;

      data.push({
        monthLabel,
        occupiedRooms: occupiedRoomsCount,
        bookingCount,
        totalRooms: totalRoomsCount,
        occupancyRate,
        bookingRate,
      });

      curMonth = new Date(year, month + 1, 1);
    }

    return data;
  }, [rooms, allContracts, searchStartDate, searchEndDate]);

  const chartRange = useMemo(() => {
    if (filterMode === 'yearly') {
      return {
        start: new Date(startYear, 0, 1),
        end: new Date(endYear, 11, 31),
      };
    }

    if (filterMode === 'monthly' && selectedYearStart === selectedYearEnd) {
      return {
        start: new Date(selectedYearStart, 0, 1),
        end: new Date(selectedYearStart, 11, 31),
      };
    }

    return {
      start: new Date(searchStartDate),
      end: new Date(searchEndDate),
    };
  }, [filterMode, startYear, endYear, selectedYearStart, selectedMonthStart, selectedYearEnd, selectedMonthEnd, searchStartDate, searchEndDate]);

  const startDate = chartRange.start;
  const endDate = chartRange.end;
  const totalDays = getDaysDiff(startDate, endDate) + 1;

  const timelineMonths: { label: string, days: number }[] = [];
  let curMonthStart = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
  while (curMonthStart <= endDate) {
    const monthEnd = new Date(curMonthStart.getFullYear(), curMonthStart.getMonth() + 1, 0);
    const actualStart = curMonthStart < startDate ? startDate : curMonthStart;
    const actualEnd = monthEnd > endDate ? endDate : monthEnd;
    timelineMonths.push({
      label: curMonthStart.toLocaleDateString('th-TH', { month: 'short', year: '2-digit' }),
      days: getDaysDiff(actualStart, actualEnd) + 1
    });
    curMonthStart = new Date(curMonthStart.getFullYear(), curMonthStart.getMonth() + 1, 1);
  }

  const daysArray = Array.from({ length: totalDays }, (_, i) => {
    const d = new Date(startDate);
    d.setDate(d.getDate() + i);
    return d.getDate();
  });

  const monthOptions = useMemo(() => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const opts: { value: string; label: string }[] = [];
    let cur = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
    while (cur <= endDate) {
      opts.push({
        value: `${cur.getFullYear()}-${pad(cur.getMonth() + 1)}`,
        label: cur.toLocaleDateString('th-TH', { month: 'short', year: '2-digit' }),
      });
      cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    }
    return opts;
  }, [startDate, endDate]);

  const getBlocksForRoom = (roomId: string) => {
    const blocks: Block[] = [];

    allContracts.forEach(c => {
      const isCancelled = c.status === 'cancelled';
      const cancelledEnd = c.contract_end_date ? new Date(c.contract_end_date) : null;

      if (c.main_room_id === roomId && c.main_start_date && c.main_end_date) {
        const start = new Date(c.main_start_date);
        const defaultEnd = new Date(c.main_end_date);
        const end = (isCancelled && cancelledEnd) ? cancelledEnd : defaultEnd;
        if (start <= end) blocks.push({ type: 'MAIN', name: c.tenant_name, start, end, isCancelled, contract: c });
      }

      if (c.temp_room_id === roomId && c.temp_start_date && c.temp_end_date) {
        const start = new Date(c.temp_start_date);
        const defaultEnd = new Date(c.temp_end_date);
        const end = (isCancelled && cancelledEnd) ? cancelledEnd : defaultEnd;
        if (start <= end) blocks.push({ type: 'TEMP', name: c.tenant_name, start, end, isCancelled, contract: c });
      }

      if (c.move_to_room_id === roomId && c.move_start_date && c.move_end_date) {
        const start = new Date(c.move_start_date);
        const defaultEnd = new Date(c.move_end_date);
        const end = (isCancelled && cancelledEnd) ? cancelledEnd : defaultEnd;
        if (start <= end) blocks.push({ type: 'MOVE', name: c.tenant_name, start, end, isCancelled, contract: c });
      }
    });
    return blocks;
  };

  const todayOffset = getDaysDiff(startDate, new Date());
  const showTodayLine = todayOffset >= 0 && todayOffset <= totalDays;
  const showDayDetails = dayWidth >= 15;

  const displayedRooms = useMemo(() => {
    let baseRooms = filteredRooms;

    if (filterRenewal) {
      const desired = filterRenewal;
      baseRooms = baseRooms.filter(room => {
        // 1. ดึงสัญญาทั้งหมดของห้องนี้ที่คาบเกี่ยวกับช่วงเวลาของชาร์ตในปัจจุบัน
        const contractsForRoom = allContracts.filter(c => {
          const isAssigned = c.main_room_id === room.id || c.temp_room_id === room.id || c.move_to_room_id === room.id;
          if (!isAssigned) return false;

          try {
            if (c.main_room_id === room.id && c.main_start_date && (c.main_end_date || c.contract_end_date)) {
              const s = new Date(c.main_start_date);
              const endStr = c.contract_end_date || c.main_end_date;
              if (!endStr) return false;
              const e = new Date(endStr);
              return s <= chartRange.end && e >= chartRange.start;
            }
            if (c.temp_room_id === room.id && c.temp_start_date && (c.temp_end_date || c.contract_end_date)) {
              const s = new Date(c.temp_start_date);
              const endStr = c.contract_end_date || c.temp_end_date;
              if (!endStr) return false;
              const e = new Date(endStr);
              return s <= chartRange.end && e >= chartRange.start;
            }
            if (c.move_to_room_id === room.id && c.move_start_date && (c.move_end_date || c.contract_end_date)) {
              const s = new Date(c.move_start_date);
              const endStr = c.contract_end_date || c.move_end_date;
              if (!endStr) return false;
              const e = new Date(endStr);
              return s <= chartRange.end && e >= chartRange.start;
            }
          } catch (err) {
            return false;
          }

          return false;
        });

        if (contractsForRoom.length === 0) return false;

        // 🌟 2. จัดเรียงเพื่อหา "สัญญาล่าสุด" (โดยดูจากวันสิ้นสุดสัญญาที่มาทีหลังสุด)
        const latestContract = contractsForRoom.sort((a, b) => {
          const endA = new Date(a.contract_end_date || a.main_end_date || a.temp_end_date || a.move_end_date || 0).getTime();
          const endB = new Date(b.contract_end_date || b.main_end_date || b.temp_end_date || b.move_end_date || 0).getTime();
          return endB - endA; // เรียงจากสิ้นสุดหลังสุดไปหาสิ้นสุดก่อนหน้า
        })[0];

        if (!latestContract) return false;

        // 🌟 3. ตรวจเช็คเงื่อนไขความต้องการต่ออายุ "เฉพาะสัญญาล่าสุดใบนั้นใบเดียว"
        const intent = renewalIntentsMap[latestContract.id] ?? null;
        return intent === desired;
      });
    }

    if (vacantMonth) {
      const [yStr, mStr] = vacantMonth.split('-');
      const y = Number(yStr);
      const m = Number(mStr);
      const monthStart = new Date(y, m - 1, 1);
      const monthEnd = new Date(y, m, 0);
      baseRooms = baseRooms.filter(room => {
        const blocks = getBlocksForRoom(room.id);
        const occupied = blocks.some(b => !(b.end < monthStart || b.start > monthEnd));
        return !occupied;
      });
    }

    if (!filterGap) return baseRooms;
    if (filterGap === 'shortGap') {
      const thresholdDays = 365;
      return baseRooms.filter(room => {
        const blocks = getBlocksForRoom(room.id)
          .map(b => ({ start: b.start, end: b.end }))
          .map(b => ({ start: b.start < chartRange.start ? chartRange.start : b.start, end: b.end > chartRange.end ? chartRange.end : b.end }))
          .filter(b => b.end >= b.start)
          .sort((a, b) => a.start.getTime() - b.start.getTime());

        if (blocks.length < 2) return false;

        for (let i = 0; i < blocks.length - 1; i++) {
          const prev = blocks[i];
          const next = blocks[i + 1];
          const gapDays = getDaysDiff(prev.end, next.start) - 1;
          if (gapDays > 0 && gapDays < thresholdDays) return true;
        }

        return false;
      });
    }

    return baseRooms;
  }, [filteredRooms, filterGap, allContracts, chartRange, filterRenewal, renewalIntentsMap]);


  // 🌟 Logic การทำ Windowing / Virtual Scroll เรนเดอร์เฉพาะแถวที่ปรากฏบนหน้าจอ
  const rowHeight = 48; // อ้างอิงจาก h-12 = 48px
  const overscan = 10; // สำรองบรรทัดไว้เรนเดอร์ล่วงหน้ากันกระตุก
  const containerViewportHeight = typeof window !== 'undefined' ? window.innerHeight : 1000;
  const startIndex = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const endIndex = Math.min(displayedRooms.length - 1, Math.floor((scrollTop + containerViewportHeight) / rowHeight) + overscan);

  // ตัดข้อมูลเฉพาะห้องพักที่ต้องเรนเดอร์
  const visibleRooms = displayedRooms.slice(startIndex, endIndex + 1);

  const renewalMetrics = useMemo(() => {
    const notAsked = new Set<string>();
    const notRenew = new Set<string>();
    const renewRoomIds = new Set<string>();
    let renewUnassigned = 0;

    allContracts.forEach(c => {
      const intent = renewalIntentsMap[c.id] ?? null;
      if (intent === null || intent === 'not_asked') {
        notAsked.add(c.id);
        return;
      }

      if (intent === 'not_renew') {
        notRenew.add(c.id);
        return;
      }

      if (intent === 'renew' || intent === 'renew_no_room') {
        let added = false;
        if (c.main_room_id) { renewRoomIds.add(c.main_room_id); added = true; }
        if (c.move_to_room_id) { renewRoomIds.add(c.move_to_room_id); added = true; }
        if (c.temp_room_id) { renewRoomIds.add(c.temp_room_id); added = true; }
        if (!added) renewUnassigned += 1;
      }
    });

    return {
      notAskedCount: notAsked.size,
      notRenewCount: notRenew.size,
      renewRoomsCount: renewRoomIds.size + renewUnassigned,
    };
  }, [allContracts, renewalIntentsMap]);


  return (
    <div className="flex-1 p-6 md:p-8 max-w-[1600px] mx-auto w-full space-y-6">
      {/* Header & Filters Section */}
      <section className="flex flex-col xl:flex-row xl:justify-between xl:items-end gap-4">
        <div className="bg-white p-3 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-end gap-3">
          <div className="px-1">
            <label className="block text-xs font-medium text-slate-600 mb-1.5">โหมดการเลือกช่วงเวลา</label>
            <select
              className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
              value={filterMode}
              onChange={(e) => setFilterMode(e.target.value as any)}
            >
              <option value="custom">กำหนดเอง (Custom)</option>
              <option value="yearly">รายปี (Yearly)</option>
              <option value="monthly">รายเดือน (Monthly)</option>
            </select>
          </div>

          {filterMode === 'yearly' && (
            <>
              <div className="px-1">
                <label className="block text-xs font-medium text-slate-600 mb-1.5">ตั้งแต่ปี</label>
                <select
                  className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 tabular-nums outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                  value={startYear}
                  onChange={(e) => handleStartYearChange(Number(e.target.value))}
                >
                  {[2024, 2025, 2026, 2027, 2028, 2029, 2030].map(y => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
              <div className="px-1">
                <label className="block text-xs font-medium text-slate-600 mb-1.5">ถึงปี</label>
                <select
                  className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 tabular-nums outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                  value={endYear}
                  onChange={(e) => handleEndYearChange(Number(e.target.value))}
                >
                  {[2024, 2025, 2026, 2027, 2028, 2029, 2030].map(y => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
            </>
          )}

          {filterMode === 'monthly' && (
            <>
              <div className="px-1">
                <label className="block text-xs font-medium text-slate-600 mb-1.5">เดือนเริ่มต้น</label>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                    value={selectedMonthStart}
                    onChange={(e) => handleMonthlyStartChange(selectedYearStart, Number(e.target.value))}
                  >
                    {[
                      { v: 1, l: "มกราคม" }, { v: 2, l: "กุมภาพันธ์" }, { v: 3, l: "มีนาคม" },
                      { v: 4, l: "เมษายน" }, { v: 5, l: "พฤษภาคม" }, { v: 6, l: "มิถุนายน" },
                      { v: 7, l: "กรกฎาคม" }, { v: 8, l: "สิงหาคม" }, { v: 9, l: "กันยายน" },
                      { v: 10, l: "ตุลาคม" }, { v: 11, l: "พฤศจิกายน" }, { v: 12, l: "ธันวาคม" }
                    ].map(m => (
                      <option key={m.v} value={m.v}>{m.l}</option>
                    ))}
                  </select>
                  <select
                    className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 tabular-nums outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                    value={selectedYearStart}
                    onChange={(e) => handleMonthlyStartChange(Number(e.target.value), selectedMonthStart)}
                  >
                    {[2024, 2025, 2026, 2027, 2028, 2029, 2030].map(y => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="px-1">
                <label className="block text-xs font-medium text-slate-600 mb-1.5">เดือนสิ้นสุด</label>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                    value={selectedMonthEnd}
                    onChange={(e) => handleMonthlyEndChange(selectedYearEnd, Number(e.target.value))}
                  >
                    {[
                      { v: 1, l: "มกราคม" }, { v: 2, l: "กุมภาพันธ์" }, { v: 3, l: "มีนาคม" },
                      { v: 4, l: "เมษายน" }, { v: 5, l: "พฤษภาคม" }, { v: 6, l: "มิถุนายน" },
                      { v: 7, l: "กรกฎาคม" }, { v: 8, l: "สิงหาคม" }, { v: 9, l: "กันยายน" },
                      { v: 10, l: "ตุลาคม" }, { v: 11, l: "พฤศจิกายน" }, { v: 12, l: "ธันวาคม" }
                    ].map(m => (
                      <option key={m.v} value={m.v}>{m.l}</option>
                    ))}
                  </select>
                  <select
                    className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 tabular-nums outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                    value={selectedYearEnd}
                    onChange={(e) => handleMonthlyEndChange(Number(e.target.value), selectedMonthEnd)}
                  >
                    {[2024, 2025, 2026, 2027, 2028, 2029, 2030].map(y => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}

          {filterMode === 'custom' && (
            <>
              <div className="px-1">
                <label className="block text-xs font-medium text-slate-600 mb-1.5">แสดงตั้งแต่ (Start)</label>
                <input
                  type="date"
                  className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors"
                  value={searchStartDate}
                  onChange={(e) => setSearchStartDate(e.target.value)}
                />
              </div>
              <div className="px-1">
                <label className="block text-xs font-medium text-slate-600 mb-1.5">ถึงวันที่ (End)</label>
                <input
                  type="date"
                  className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors"
                  value={searchEndDate}
                  onChange={(e) => setSearchEndDate(e.target.value)}
                />
              </div>
            </>
          )}

          <button
            onClick={fetchDashboardData}
            className="bg-[#0A2647] hover:bg-[#133863] text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors h-[38px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
          >
            อัปเดตข้อมูล
          </button>
        </div>
      </section>

      {/* Renewal / Waitlist Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col justify-between">
          <div className="text-xs font-medium text-amber-700">ลูกบ้านยังไม่แจ้งความประสงค์</div>
          <div className="text-3xl font-semibold text-[#0A2647] mt-3 tabular-nums">
            {loading ? '-' : renewalMetrics.notAskedCount}{' '}
            <span className="text-sm font-normal text-slate-500">คน</span>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-emerald-700">ต่อสัญญา</div>
            <div className="text-xs text-slate-400 mt-0.5">นับทั้งห้องเดิมและห้องใหม่</div>
          </div>
          <div className="text-3xl font-semibold text-emerald-700 mt-3 tabular-nums">
            {loading ? '-' : renewalMetrics.renewRoomsCount}{' '}
            <span className="text-sm font-normal text-slate-500">ห้อง/รายการ</span>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col justify-between">
          <div className="text-xs font-medium text-red-600">ไม่ต่อสัญญา</div>
          <div className="text-3xl font-semibold text-red-600 mt-3 tabular-nums">
            {loading ? '-' : renewalMetrics.notRenewCount}{' '}
            <span className="text-sm font-normal text-slate-500">คน</span>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex flex-col justify-between">
          <div className="flex justify-between items-start gap-2">
            <div className="text-xs font-medium text-rose-700">จองไม่ระบุห้อง</div>
            <Link
              href="/waitlists"
              className="bg-rose-50 text-rose-700 border border-rose-200/70 px-2.5 py-1 rounded-md text-xs font-medium hover:bg-rose-600 hover:text-white hover:border-rose-600 transition-colors"
            >
              จัดสรรห้อง
            </Link>
          </div>
          <div className="text-3xl font-semibold text-rose-600 mt-3 tabular-nums">
            {loading ? '-' : waitlistCount}{' '}
            <span className="text-sm font-normal text-slate-500">คิว</span>
          </div>
        </div>
      </section>

      {/* Monthly Occupancy Rate Section */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-6">
        <div className="mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h2 className="font-semibold text-[#0A2647] text-base flex items-center gap-2.5">
            <span className="w-8 h-8 bg-slate-100 border border-slate-200/70 rounded-lg text-[#0A2647] flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18 9 11.25l4.306 4.306a11.95 11.95 0 0 1 5.814-5.518l2.74-1.22m0 0-5.94-2.281m5.94 2.28-2.28 5.941" />
              </svg>
            </span>
            อัตราการเข้าพักและการจองรายเดือน
          </h2>
          <span className="text-xs text-slate-500">Occupancy Rate + Booking Rate</span>
        </div>
        {loading ? (
          <div className="flex justify-center py-8">
            <div className="w-7 h-7 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
                <span className="w-2.5 h-2.5 rounded-full bg-[#0A2647]"></span> อัตราการเข้าพัก
              </div>
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
                <span className="w-2.5 h-2.5 rounded-full bg-[#D97706]"></span> อัตราการจอง
              </div>
            </div>

            <div className="overflow-x-auto pb-1">
              <div className="min-w-[720px]">
                <svg width={Math.max(720, occupancyData.length * 120)} height={260} className="rounded-xl bg-slate-50/70 border border-slate-200/60">
                  <g>
                    {[0, 20, 40, 60, 80, 100].map((gridValue) => {
                      const y = 220 - (gridValue / 100) * 160;
                      return (
                        <g key={gridValue}>
                          <line x1={40} y1={y} x2={Math.max(720, occupancyData.length * 120) - 20} y2={y} stroke="#CBD5E1" strokeWidth="1" strokeDasharray="4 4" />
                          <text x={8} y={y + 4} fill="#64748B" fontSize="11" fontWeight="500">{gridValue}%</text>
                        </g>
                      );
                    })}
                  </g>
                  <g>
                    {(() => {
                      const chartWidth = Math.max(720, occupancyData.length * 120);
                      const padding = 40;
                      const step = occupancyData.length > 1 ? (chartWidth - padding - 20) / (occupancyData.length - 1) : 0;
                      const lineHeight = 160;
                      const occupancyPoints = occupancyData.map((data, idx) => {
                        const x = padding + idx * step;
                        const y = 220 - (data.occupancyRate / 100) * lineHeight;
                        return `${x},${y}`;
                      }).join(' ');
                      const bookingPoints = occupancyData.map((data, idx) => {
                        const x = padding + idx * step;
                        const y = 220 - (data.bookingRate / 100) * lineHeight;
                        return `${x},${y}`;
                      }).join(' ');
                      return (
                        <>
                          <polyline points={occupancyPoints} fill="none" stroke="#0A2647" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                          <polyline points={bookingPoints} fill="none" stroke="#D97706" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                          {occupancyData.map((data, idx) => {
                            const x = padding + idx * step;
                            const occupancyY = 220 - (data.occupancyRate / 100) * lineHeight;
                            const bookingY = 220 - (data.bookingRate / 100) * lineHeight;
                            return (
                              <g key={idx}>
                                <circle cx={x} cy={occupancyY} r="4.5" fill="#0A2647" stroke="#FFFFFF" strokeWidth="2" />
                                <circle cx={x} cy={bookingY} r="4.5" fill="#D97706" stroke="#FFFFFF" strokeWidth="2" />
                                <text x={x} y={242} fill="#334155" fontSize="11" textAnchor="middle">{data.monthLabel}</text>
                              </g>
                            );
                          })}
                        </>
                      );
                    })()}
                  </g>
                </svg>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Gantt Chart Section */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden flex flex-col">

        {/* Room Filters Bar */}
        <div className="p-4 px-5 border-b border-slate-200/70 bg-slate-50/60 flex flex-wrap items-center gap-3 z-20">
          <span className="text-xs font-medium text-slate-600 flex items-center gap-1.5">
            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" /></svg>
            กรองห้องพัก:
          </span>
          <select value={filterBuilding} onChange={(e) => setFilterBuilding(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[112px]">
            <option value="">ทุกตึก</option>
            {uniqueBuildings.map((b, i) => <option key={i} value={b}>{b}</option>)}
          </select>
          <select value={filterFloor} onChange={(e) => setFilterFloor(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[100px]">
            <option value="">ทุกชั้น</option>
            {uniqueFloors.map((f, i) => <option key={i} value={String(f)}>ชั้น {f}</option>)}
          </select>
          <select value={filterRoomType} onChange={(e) => setFilterRoomType(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[140px]">
            <option value="">ทุกประเภทห้อง</option>
            {uniqueRoomTypes.map((type, i) => <option key={i} value={type}>{type}</option>)}
          </select>
          <select value={filterKitchen} onChange={(e) => setFilterKitchen(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[120px]">
            <option value="">ทุกประเภทครัว</option>
            {uniqueKitchens.map((k, i) => <option key={i} value={k}>{k}</option>)}
          </select>
          <select value={filterView} onChange={(e) => setFilterView(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[112px]">
            <option value="">ทุกทิศ</option>
            {uniqueViews.map((v, i) => <option key={i} value={v}>{v}</option>)}
          </select>
          <select value={filterGap} onChange={(e) => setFilterGap(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[132px]">
            <option value="">ทุกช่องว่าง</option>
            <option value="shortGap">ช่องว่าง &lt; 1 ปี</option>
          </select>
          <select value={filterRenewal} onChange={(e) => setFilterRenewal(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[152px]">
            <option value="">ทุกความประสงค์</option>
            <option value="renew">ต่อสัญญาห้องเดิม</option>
            <option value="renew_no_room">แต่สัญญาไม่ระบุห้อง</option>
            <option value="not_renew">ไม่ต่อสัญญา</option>
            <option value="not_asked">ยังไม่ได้สอบถาม</option>
            <option value="pending">รอตอบกลับ</option>
          </select>
          <select value={vacantMonth} onChange={(e) => setVacantMonth(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[152px]">
            <option value="">ทุกเดือน</option>
            {monthOptions.map((m, i) => (
              <option key={i} value={m.value}>{m.label}</option>
            ))}
          </select>
          <input
            type="search"
            value={roomSearch}
            onChange={(e) => setRoomSearch(e.target.value)}
            placeholder="ค้นหาเลขห้องหรือชื่อ"
            aria-label="ค้นหาเลขห้องหรือชื่อ"
            className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#0A2647]/25 min-w-[190px]"
          />
          <span className="text-xs text-slate-600 font-medium ml-auto tabular-nums">พบ {displayedRooms.length} ห้อง</span>
        </div>

        {/* Toolbar (Zoom & Legend) */}
        <div className="p-4 px-5 border-b border-slate-200/70 bg-white flex flex-wrap gap-4 justify-between items-center z-20">
          <div className="flex items-center gap-4">
            <h2 className="font-semibold text-[#0A2647] text-base flex items-center gap-2.5">
              <span className="w-8 h-8 bg-slate-100 border border-slate-200/70 rounded-lg text-[#0A2647] flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25H12" />
                </svg>
              </span>
              ผังตารางห้องพัก
            </h2>

            <div className="flex items-center gap-2.5 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-200/70">
              <span className="text-xs font-medium text-slate-500">ซูม</span>
              <button onClick={() => setDayWidth(Math.max(3, dayWidth - 5))} aria-label="ซูมออก" className="text-slate-500 hover:text-[#0A2647] font-semibold w-5 h-5 flex items-center justify-center rounded-md hover:bg-white transition-colors cursor-pointer">-</button>
              <input
                type="range" min="3" max="40" value={dayWidth}
                onChange={(e) => setDayWidth(Number(e.target.value))}
                aria-label="ปรับระดับการซูม"
                className="w-24 h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-[#0A2647]"
              />
              <button onClick={() => setDayWidth(Math.min(40, dayWidth + 5))} aria-label="ซูมเข้า" className="text-slate-500 hover:text-[#0A2647] font-semibold w-5 h-5 flex items-center justify-center rounded-md hover:bg-white transition-colors cursor-pointer">+</button>
            </div>
          </div>

          <div className="flex flex-wrap gap-4 text-xs font-medium text-slate-600 bg-slate-50 px-4 py-2 rounded-lg border border-slate-200/70">
            <div className="flex items-center gap-2"><span className="w-3 h-3 bg-amber-500 rounded-xs"></span> ห้องชั่วคราว</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 bg-[#0A2647] rounded-xs"></span> ห้องหลัก</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 bg-sky-600 rounded-xs"></span> ห้องย้าย</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 bg-slate-200 border border-slate-300 rounded-xs flex items-center justify-center overflow-hidden"><div className="w-full h-px bg-red-500 transform -rotate-45"></div></span> ยกเลิกสัญญา</div>
          </div>
        </div>

        {/* Chart Body */}
        <div
          ref={scrollContainerRef}
          className="overflow-auto max-h-[75vh] relative select-none custom-scrollbar bg-[#F8FAFC] dark:bg-[#031222]"
          style={{ cursor: 'grab' }}
          onMouseDown={handleMouseDown}
          onMouseLeave={handleMouseLeaveOrUp}
          onMouseUp={handleMouseLeaveOrUp}
          onMouseMove={handleMouseMove}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <div style={{ width: `${110 + totalDays * dayWidth}px` }} className="flex relative min-w-full">

            {/* Sidebar Room Numbers */}
            <div className="w-[110px] shrink-0 sticky left-0 z-31 bg-white dark:bg-[#001128] border-r border-slate-200 dark:border-slate-800 shadow-[4px_0_15px_-5px_rgba(0,0,0,0.05)]">
              <div className={`sticky top-0 z-40 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#001128] flex items-center justify-center text-xs font-medium text-slate-500 dark:text-slate-400 ${showDayDetails ? 'h-[48px]' : 'h-[32px]'}`}>
                เลขห้อง
              </div>

              {/* Virtual Scroll */}
              <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-[#001128] relative" style={{ height: displayedRooms.length * rowHeight }}>
                {startIndex > 0 && <div style={{ height: startIndex * rowHeight }} />}
                {visibleRooms.map(room => (
                  <div key={room.id} className="h-12 flex items-center justify-center font-semibold text-sm text-[#0A2647] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors bg-white dark:bg-[#001128] tabular-nums">
                    {room.room_number}
                  </div>
                ))}
              </div>
            </div>

            {/* Scrollable Timeline */}
            <div className="flex-1 relative">
              <div className="sticky top-0 z-30 shadow-xs">
                <div className={`flex bg-slate-100/95 dark:bg-[#001128]/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 ${showDayDetails ? 'h-6' : 'h-[32px]'}`}>
                  {timelineMonths.map((m, idx) => (
                    <div key={idx} style={{ width: `${m.days * dayWidth}px` }} className="border-r border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-400 flex items-center px-2 shrink-0 overflow-hidden">
                      {dayWidth < 5 ? m.label.split(' ')[0] : m.label}
                    </div>
                  ))}
                </div>

                {showDayDetails && (
                  <div className="flex h-6 bg-white/95 dark:bg-[#001128]/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800">
                    {daysArray.map((dayNum, idx) => (
                      <div key={idx} style={{ width: `${dayWidth}px` }} className="border-r border-slate-100 dark:border-slate-800/50 text-[11px] font-medium flex items-center justify-center shrink-0 text-slate-500 dark:text-slate-500 tabular-nums">
                        {dayNum}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {showTodayLine && (
                <div style={{ left: `${todayOffset * dayWidth}px` }} className="absolute top-0 bottom-0 w-0.5 bg-rose-500 z-10 pointer-events-none flex justify-center">
                  <div className="px-1.5 py-0.5 h-fit bg-rose-500 text-white text-[10px] font-medium rounded-sm mt-2 whitespace-nowrap">วันนี้</div>
                </div>
              )}

              {/* Rooms Rows */}
              <div className="divide-y divide-slate-100/60 dark:divide-slate-800/40 relative" style={{ height: displayedRooms.length * rowHeight }}>
                {startIndex > 0 && <div style={{ height: startIndex * rowHeight }} />}
                {visibleRooms.map(room => {
                  const roomBlocks = getBlocksForRoom(room.id);
                  return (
                    <div key={room.id} className="h-12 relative group w-full hover:bg-white/60 dark:hover:bg-white/5 overflow-hidden transition-colors">
                      {roomBlocks.map((block, idx) => {
                        const offsetDays = getDaysDiff(startDate, block.start);
                        const durationDays = getDaysDiff(block.start, block.end) + 1;

                        const leftPx = offsetDays * dayWidth;
                        const widthPx = durationDays * dayWidth;

                        if (block.end < startDate || block.start > endDate) return null;

                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setSelectedBlockForDetail(block)}
                            style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                            className={`absolute top-2 bottom-2 overflow-hidden rounded-md text-xs font-medium text-white flex items-center px-2 cursor-pointer transition-colors duration-150 hover:z-30 border border-white/25
                            ${block.type === 'TEMP' ? 'bg-amber-500 hover:bg-amber-600' :
                                block.type === 'MOVE' ? 'bg-sky-600 hover:bg-sky-700' :
                                  'bg-[#0A2647] hover:bg-[#133863]'}
                          `}
                            title={`คลิกเพื่อดูรายละเอียดคุณ ${block.name} ${block.isCancelled ? '(ยกเลิก)' : ''} | เข้า: ${block.start.toLocaleDateString('th-TH')} | ออก: ${block.end.toLocaleDateString('th-TH')}`}
                          >
                            {widthPx > 35 && <span className="truncate w-full text-left pointer-events-none">{block.name}</span>}
                          </button>
                        );
                      })}

                      {showDayDetails && (
                        <div className="absolute inset-0 flex pointer-events-none opacity-40">
                          {daysArray.map((_, idx) => (
                            <div key={idx} style={{ width: `${dayWidth}px` }} className={`border-r h-full ${idx % 7 === 0 ? 'border-slate-300/50' : 'border-slate-200/30'}`}></div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {displayedRooms.length === 0 && (
                  <div className="p-10 text-center text-sm text-slate-400 bg-slate-50/50">
                    ไม่พบห้องพักที่ตรงกับตัวกรองที่คุณเลือก
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─── Tenant & Contract Details Modal ─── */}
      {selectedBlockForDetail && (() => {
        const c = selectedBlockForDetail.contract;

        const formatDateTH = (dateStr?: string | Date) => {
          if (!dateStr) return null;
          const date = typeof dateStr === 'string' ? new Date(dateStr) : dateStr;
          if (date.getTime() === new Date('2000-01-01').getTime() || date.getTime() === new Date('2099-12-31').getTime()) return null;
          return date.toLocaleDateString('th-TH', {
            day: 'numeric',
            month: 'short',
            year: '2-digit'
          });
        };

        const getRoomNumber = (roomId?: string) => {
          if (!roomId) return null;
          const room = rooms.find(r => r.id === roomId);
          return room ? room.room_number : null;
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

        return (
          <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
            <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-lg border border-slate-200 flex flex-col max-h-[90vh]">
              {/* Modal Header */}
              <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center shrink-0 bg-slate-50/70">
                <div>
                  <h2 className="text-base font-semibold text-[#0A2647]">ข้อมูลผู้เช่าและสัญญา</h2>
                  <p className="text-xs text-slate-500 mt-0.5">ข้อมูลการเช่าและการจัดสรรห้องพัก</p>
                </div>
                <button
                  onClick={() => setSelectedBlockForDetail(null)}
                  aria-label="ปิดหน้าต่าง"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-6 space-y-5 overflow-y-auto">
                {/* Visual Header */}
                <div className="flex items-center gap-4 bg-slate-50 border border-slate-200/80 rounded-xl p-4">
                  <div className="w-12 h-12 bg-[#0A2647] text-white rounded-xl flex items-center justify-center shrink-0">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z" />
                    </svg>
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-semibold text-[#0A2647] truncate" title={c.tenant_name}>คุณ {c.tenant_name}</h3>
                    <div className="mt-1 flex items-center gap-2">
                      {getStatusBadge(c.status)}
                    </div>
                  </div>
                </div>

                {/* Contract Meta Info */}
                <div className="space-y-3">
                  <p className="text-xs font-semibold text-slate-600">รายละเอียดสัญญา</p>

                  <div className="grid grid-cols-1 gap-2.5">
                    {/* ระยะเวลาสัญญาหลัก */}
                    <div className="flex items-center justify-between p-3 bg-slate-50/70 border border-slate-200/70 rounded-xl">
                      <div className="flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
                        </svg>
                        <span className="text-xs font-medium text-slate-600">ระยะเวลาสัญญาหลัก</span>
                      </div>
                      <span className="text-xs font-semibold text-slate-800 tabular-nums">
                        {formatDateTH(c.contract_start_date) || '-'} - {formatDateTH(c.contract_end_date) || '-'}
                      </span>
                    </div>

                    {/* วันที่เช็คอินจริง */}
                    <div className="flex items-center justify-between p-3 bg-slate-50/70 border border-slate-200/70 rounded-xl">
                      <div className="flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z" />
                        </svg>
                        <span className="text-xs font-medium text-slate-600">วันเช็คอินจริง</span>
                      </div>
                      <span className="text-xs font-semibold text-slate-800 tabular-nums">
                        {formatDateTH(c.actual_check_in_date) || '-'}
                      </span>
                    </div>

                    {/* ค่าเช่ารายเดือน */}
                    <div className="flex items-center justify-between p-3 bg-slate-50/70 border border-slate-200/70 rounded-xl">
                      <div className="flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                        </svg>
                        <span className="text-xs font-medium text-slate-600">ค่าเช่ารายเดือน</span>
                      </div>
                      <span className="text-xs font-semibold text-slate-900 bg-white border border-slate-200 px-2.5 py-1 rounded-md tabular-nums">
                        {c.monthly_rent != null ? `${Number(c.monthly_rent).toLocaleString('th-TH')} บาท` : '-'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Renewal Status */}
                <div className="pt-1">
                  <p className="text-xs font-semibold text-slate-600">สถานะการต่อสัญญา</p>
                  <div className="mt-2">
                    {modalRenewalIntent === null ? (
                      <span className="text-xs text-slate-500">ไม่มีข้อมูลการต่อสัญญา</span>
                    ) : modalRenewalIntent === 'pending' ? (
                      <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200/70">รอดำเนินการ</span>
                    ) : modalRenewalIntent === 'not_asked' ? (
                      <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200/70">ยังไม่ได้สอบถาม</span>
                    ) : modalRenewalIntent === 'renew' ? (
                      <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70">ต่อสัญญาห้องเดิม</span>
                    ) : modalRenewalIntent === 'renew_no_room' ? (
                      <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-sky-50 text-sky-700 border border-sky-200/70">ต่อสัญญาไม่ระบุห้อง</span>
                    ) : modalRenewalIntent === 'not_renew' ? (
                      <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-red-700 border border-red-200/70">ไม่ต้องการต่อ</span>
                    ) : (
                      <span className="text-xs text-slate-500">{modalRenewalIntent}</span>
                    )}
                  </div>
                </div>

                {/* Allocated Rooms Breakdown */}
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <p className="text-xs font-semibold text-slate-600">ห้องพักที่จัดสรรในสัญญานี้</p>

                  <div className="flex flex-row flex-nowrap gap-3 overflow-x-auto pb-1 scrollbar-hide min-w-0">
                    {/* ห้องพักชั่วคราว */}
                    {c.temp_room_id && (
                      <div className="shrink-0 w-[148px] rounded-xl border border-amber-200/70 bg-amber-50/70 p-3 min-h-[84px] flex flex-col justify-between">
                        <div>
                          <div className="text-xs font-medium text-amber-800 mb-0.5">ห้องพักชั่วคราว</div>
                          <div className="font-semibold text-slate-900 text-sm tabular-nums">ห้อง {getRoomNumber(c.temp_room_id) || '-'}</div>
                        </div>
                        <div className="text-xs text-slate-600 mt-1.5 truncate tabular-nums">
                          {formatDateTH(c.temp_start_date) || '-'} - {formatDateTH(c.temp_end_date) || '-'}
                        </div>
                      </div>
                    )}

                    {/* ห้องพักหลัก */}
                    <div className="shrink-0 w-[148px] rounded-xl border border-slate-200 bg-slate-50 p-3 min-h-[84px] flex flex-col justify-between">
                      <div>
                        <div className="text-xs font-medium text-slate-500 mb-0.5">ห้องพักหลัก</div>
                        <div className="font-semibold text-slate-900 text-sm truncate tabular-nums">
                          {c.main_room_id ? `ห้อง ${getRoomNumber(c.main_room_id)}` : 'ยังไม่ระบุห้อง'}
                        </div>
                      </div>
                      <div className="text-xs text-slate-600 mt-1.5 truncate tabular-nums">
                        {formatDateTH(c.main_start_date) || '-'} - {formatDateTH(c.main_end_date) || '-'}
                      </div>
                    </div>

                    {/* ย้ายห้องไปที่ */}
                    {c.move_to_room_id && (
                      <div className="shrink-0 w-[148px] rounded-xl border border-sky-200 bg-sky-50/70 p-3 min-h-[84px] flex flex-col justify-between">
                        <div>
                          <div className="text-xs font-medium text-sky-800 mb-0.5">ย้ายห้องไปที่</div>
                          <div className="font-semibold text-slate-900 text-sm tabular-nums">ห้อง {getRoomNumber(c.move_to_room_id) || '-'}</div>
                        </div>
                        <div className="text-xs text-slate-600 mt-1.5 truncate tabular-nums">
                          {formatDateTH(c.move_start_date) || '-'} - {formatDateTH(c.move_end_date) || '-'}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="px-6 py-4 border-t border-slate-200/80 bg-slate-50/70 flex gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedBlockForDetail(null)}
                  className="w-full px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors text-center cursor-pointer"
                >
                  ปิดหน้าต่าง
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}