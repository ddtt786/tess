/**
 * @fileoverview Region tables of Entry's expansion blocks: weather area codes
 * (`EXPANSION_BLOCK.weather.locationMap`) and festival areas (`festival.locationMap`).
 */

/** Weather: province key → its code and district codes. */
export const WEATHER_AREAS: Record<string, { code: string; sub: Record<string, string> }> = {
  "Seoul": {
    "code": "1100000000",
    "sub": {
      "jongno_gu": "1111000000",
      "jung_gu": "1114000000",
      "yongsan_gu": "1117000000",
      "seongdong_gu": "1120000000",
      "gwangjin_gu": "1121500000",
      "dongdaemun_gu": "1123000000",
      "jungnang_gu": "1126000000",
      "seongbuk_gu": "1129000000",
      "gangbuk_gu": "1130500000",
      "dobong_gu": "1132000000",
      "nowon_gu": "1135000000",
      "eunpyeong_gu": "1138000000",
      "seodaemun_gu": "1141000000",
      "mapo_gu": "1144000000",
      "yangcheon_gu": "1147000000",
      "gangseo_gu": "1150000000",
      "guro_gu": "1153000000",
      "geumcheon_gu": "1154500000",
      "yeongdeungpo_gu": "1156000000",
      "dongjak_gu": "1159000000",
      "gwanak_gu": "1162000000",
      "seocho_gu": "1165000000",
      "gangnam_gu": "1168000000",
      "songpa_gu": "1171000000",
      "gangdong_gu": "1174000000"
    }
  },
  "Busan": {
    "code": "2600000000",
    "sub": {
      "jung_gu": "2611000000",
      "seo_gu": "2614000000",
      "dong_gu": "2617000000",
      "yeongdo_gu": "2620000000",
      "busanjin_gu": "2623000000",
      "dongnae_gu": "2626000000",
      "nam_gu": "2629000000",
      "buk_gu": "2632000000",
      "haeundae_gu": "2635000000",
      "saha_gu": "2638000000",
      "geumjeong_gu": "2641000000",
      "gangseo_gu": "2644000000",
      "yeonje": "2647000000",
      "suyeong_gu": "2650000000",
      "sasang_gu": "2653000000",
      "gijang": "2671000000"
    }
  },
  "Daegu": {
    "code": "2700000000",
    "sub": {
      "jung_gu": "2711000000",
      "dong_gu": "2714000000",
      "seo_gu": "2717000000",
      "nam_gu": "2720000000",
      "buk_gu": "2723000000",
      "suseong_gu": "2726000000",
      "dalseo_gu": "2729000000",
      "dalseong": "2771000000",
      "gunwi": "2772000000"
    }
  },
  "Incheon": {
    "code": "2800000000",
    "sub": {
      "jung_gu": "2811000000",
      "dong_gu": "2814000000",
      "nam_gu": "2817000000",
      "yeonsu_gu": "2818500000",
      "namdong_gu": "2820000000",
      "bupyeong_gu": "2823700000",
      "gyeyang_gu": "2824500000",
      "seo_gu": "2826000000",
      "ganghwa": "2871000000",
      "ongjin_gun": "2872000000"
    }
  },
  "Gwangju": {
    "code": "2900000000",
    "sub": {
      "dong_gu": "2911000000",
      "seo_gu": "2914000000",
      "nam_gu": "2915500000",
      "buk_gu": "2917000000",
      "gwangsan_gu": "2920000000"
    }
  },
  "Daejeon": {
    "code": "3000000000",
    "sub": {
      "dong_gu": "3011000000",
      "jung_gu": "3014000000",
      "western": "3017000000",
      "yuseong_gu": "3020000000",
      "daedeok_gu": "3023000000"
    }
  },
  "Ulsan": {
    "code": "3100000000",
    "sub": {
      "jung_gu": "3111000000",
      "nam_gu": "3114000000",
      "dong_gu": "3117000000",
      "buk_gu": "3120000000",
      "ulju": "3171000000"
    }
  },
  "Sejong": {
    "code": "3600000000",
    "sub": {}
  },
  "Gyeonggi-do": {
    "code": "4100000000",
    "sub": {
      "suwon_si": "4111000000",
      "seongnam": "4113000000",
      "uijeongbu": "4115000000",
      "anyang_si": "4117000000",
      "bucheon_si": "4119000000",
      "gwangmyeong_si": "4121000000",
      "pyeongtaek_si": "4122000000",
      "dongducheon_si": "4125000000",
      "ansan_si": "4127000000",
      "goyang_si": "4128000000",
      "gwacheon_si": "4129000000",
      "guri": "4131000000",
      "namyangju_si": "4136000000",
      "osan": "4137000000",
      "siheung": "4139000000",
      "gunpo_si": "4141000000",
      "uiwang_si": "4143000000",
      "hanam": "4145000000",
      "yongin_si": "4146000000",
      "paju": "4148000000",
      "icheon": "4150000000",
      "anseong_si": "4155000000",
      "gimpo": "4157000000",
      "hwaseong_si": "4159000000",
      "gwangju": "4161000000",
      "yangju_si": "4163000000",
      "pocheon": "4165000000",
      "yeoju": "4167000000",
      "yeoncheon_gun": "4180000000",
      "gapyeong_gun": "4182000000",
      "yangpyeong": "4183000000"
    }
  },
  "Gangwon": {
    "code": "5100000000",
    "sub": {
      "chuncheon": "5111000000",
      "wonju": "5113000000",
      "gangneung_si": "5115000000",
      "donghae": "5117000000",
      "taebaek_si": "5119000000",
      "sokcho city": "5121000000",
      "samcheok_si": "5123000000",
      "hongcheon": "5172000000",
      "hoengseong_gun": "5173000000",
      "yeongwol_gun": "5175000000",
      "pyeongchang": "5176000000",
      "jeongseon": "5177000000",
      "cheolwon": "5178000000",
      "hwacheon": "5179000000",
      "yanggu": "5180000000",
      "inje": "5181000000",
      "goseong": "5182000000",
      "yangyang": "5183000000"
    }
  },
  "Chungcheongbuk-do": {
    "code": "4300000000",
    "sub": {
      "cheongju": "4311000000",
      "chungju": "4313000000",
      "jecheon": "4315000000",
      "boeun": "4372000000",
      "okcheon": "4373000000",
      "yeongdong": "4374000000",
      "jeungpyeong": "4374500000",
      "jincheon": "4375000000",
      "goesan": "4376000000",
      "eumseong": "4377000000",
      "danyang": "4380000000"
    }
  },
  "Chungcheongnam-do": {
    "code": "4400000000",
    "sub": {
      "cheonan": "4413000000",
      "gongju": "4415000000",
      "boryeong": "4418000000",
      "asan": "4420000000",
      "seosan": "4421000000",
      "nonsan": "4423000000",
      "gyeryong": "4425000000",
      "dangjin": "4427000000",
      "geumsan": "4471000000",
      "buyeo": "4476000000",
      "seocheon": "4477000000",
      "cheongyang": "4479000000",
      "hongseong": "4480000000",
      "yesan": "4481000000",
      "taean": "4482500000"
    }
  },
  "Jeollabuk-do": {
    "code": "4500000000",
    "sub": {
      "jeonju": "4511000000",
      "gunsan_si": "4513000000",
      "iksan": "4514000000",
      "jeongeup": "4518000000",
      "namwon": "4519000000",
      "gimje_si": "4521000000",
      "wanju": "4571000000",
      "jinan": "4572000000",
      "muju": "4573000000",
      "jangsu": "4574000000",
      "imsil": "4575000000",
      "sunchang": "4577000000",
      "gochang": "4579000000",
      "buan": "4580000000"
    }
  },
  "Jeollanam-do": {
    "code": "4600000000",
    "sub": {
      "mokpo": "4611000000",
      "yosu": "4613000000",
      "suncheon_si": "4615000000",
      "naju": "4617000000",
      "gwangyang_si": "4623000000",
      "damyang": "4671000000",
      "gokseong": "4672000000",
      "gurye": "4673000000",
      "goheung": "4677000000",
      "boseong": "4678000000",
      "hwasun": "4679000000",
      "jangheung": "4680000000",
      "gangjin": "4681000000",
      "haenam": "4682000000",
      "yeongam": "4683000000",
      "muan": "4684000000",
      "hampyeong": "4686000000",
      "yeonggwang": "4687000000",
      "jangseong": "4688000000",
      "wando": "4689000000",
      "jindo": "4690000000",
      "sinan": "4691000000"
    }
  },
  "Gyeongsangbuk-do": {
    "code": "4700000000",
    "sub": {
      "pohang_si": "4711000000",
      "gyeongju_si": "4713000000",
      "gimcheon_si": "4715000000",
      "andong_si": "4717000000",
      "gumi_si": "4719000000",
      "yeongju_si": "4721000000",
      "yeongcheon_si": "4723000000",
      "sangju_si": "4725000000",
      "mungyeong_si": "4728000000",
      "gyeongsan_si": "4729000000",
      "uiseong": "4773000000",
      "cheongsong": "4775000000",
      "goryong": "4776000000",
      "yeongdeok": "4777000000",
      "cheongdo": "4782000000",
      "golyeong": "4783000000",
      "seongju": "4784000000",
      "chilgok": "4785000000",
      "yecheon": "4790000000",
      "bonghwa": "4792000000",
      "uljin": "4793000000",
      "ulleung": "4794000000"
    }
  },
  "Gyeongsangnam-do": {
    "code": "4800000000",
    "sub": {
      "changwon_si": "4811000000",
      "jinju": "4817000000",
      "tongyeong_si": "4822000000",
      "sacheon_si": "4824000000",
      "gimhae_si": "4825000000",
      "miryang_si": "4827000000",
      "geoje_si": "4831000000",
      "yangsan_si": "4833000000",
      "uiryeong": "4872000000",
      "haman": "4873000000",
      "changnyeong": "4874000000",
      "goseong": "4882000000",
      "namhae": "4884000000",
      "hadong": "4885000000",
      "sancheong": "4886000000",
      "hamyang": "4887000000",
      "geochang": "4888000000",
      "hapcheon": "4889000000"
    }
  },
  "Jeju": {
    "code": "5000000000",
    "sub": {
      "jeju_si": "5011000000",
      "seogwipo": "5013000000"
    }
  }
};

/** Festival: province key → `area` code and district names by `sigungucode` - 1. */
export const FESTIVAL_AREAS: Record<string, { code: number; sub: string[] }> = {
  "Seoul": {
    "code": 1,
    "sub": [
      "강남구",
      "강동구",
      "강북구",
      "강서구",
      "관악구",
      "광진구",
      "구로구",
      "금천구",
      "노원구",
      "도봉구",
      "동대문구",
      "동작구",
      "마포구",
      "서대문구",
      "서초구",
      "성동구",
      "성북구",
      "송파구",
      "양천구",
      "영등포구",
      "용산구",
      "은평구",
      "종로구",
      "중구",
      "중랑구"
    ]
  },
  "Incheon": {
    "code": 2,
    "sub": [
      "강화군",
      "계양구",
      "남구",
      "남동구",
      "동구",
      "부평구",
      "서구",
      "연수구",
      "옹진군",
      "중구"
    ]
  },
  "Daejeon": {
    "code": 3,
    "sub": [
      "대덕구",
      "동구",
      "서구",
      "유성구",
      "중구"
    ]
  },
  "Daegu": {
    "code": 4,
    "sub": [
      "남구",
      "달서구",
      "달성군",
      "동구",
      "북구",
      "서구",
      "수성구",
      "중구"
    ]
  },
  "Gwangju": {
    "code": 5,
    "sub": [
      "광산구",
      "남구",
      "동구",
      "북구",
      "서구"
    ]
  },
  "Busan": {
    "code": 6,
    "sub": [
      "강서구",
      "금정구",
      "기장군",
      "남구",
      "동구",
      "동래구",
      "부산진구",
      "북구",
      "사상구",
      "사하구",
      "서구",
      "수영구",
      "연제구",
      "영도구",
      "중구",
      "해운대구"
    ]
  },
  "Ulsan": {
    "code": 7,
    "sub": [
      "중구",
      "남구",
      "동구",
      "북구",
      "울주군"
    ]
  },
  "Sejong": {
    "code": 8,
    "sub": [
      "세종특별자치시"
    ]
  },
  "Gyeonggi-do": {
    "code": 31,
    "sub": [
      "가평군",
      "고양시",
      "과천시",
      "광명시",
      "광주시",
      "구리시",
      "군포시",
      "김포시",
      "남양주시",
      "동두천시",
      "부천시",
      "성남시",
      "수원시",
      "시흥시",
      "안산시",
      "안성시",
      "안양시",
      "양주시",
      "양평군",
      "여주시",
      "연천군",
      "오산시",
      "용인시",
      "의왕시",
      "의정부시",
      "이천시",
      "파주시",
      "평택시",
      "포천시",
      "하남시",
      "화성시"
    ]
  },
  "Gangwon": {
    "code": 32,
    "sub": [
      "강릉시",
      "고성군",
      "동해시",
      "삼척시",
      "속초시",
      "양구군",
      "양양군",
      "영월군",
      "원주시",
      "인제군",
      "정선군",
      "철원군",
      "춘천시",
      "태백시",
      "평창군",
      "홍천군",
      "화천군",
      "횡성군"
    ]
  },
  "Chungcheongbuk-do": {
    "code": 33,
    "sub": [
      "괴산군",
      "단양군",
      "보은군",
      "영동군",
      "옥천군",
      "음성군",
      "제천시",
      "진천군",
      "청원군",
      "청주시",
      "충주시",
      "증평군"
    ]
  },
  "Chungcheongnam-do": {
    "code": 34,
    "sub": [
      "공주시",
      "금산군",
      "논산시",
      "당진시",
      "보령시",
      "부여군",
      "서산시",
      "서천군",
      "아산시",
      "예산군",
      "천안시",
      "청양군",
      "태안군",
      "홍성군",
      "계룡시"
    ]
  },
  "Gyeongsangbuk-do": {
    "code": 35,
    "sub": [
      "경산시",
      "경주시",
      "고령군",
      "구미시",
      "군위군",
      "김천시",
      "문경시",
      "봉화군",
      "상주시",
      "성주군",
      "안동시",
      "영덕군",
      "영양군",
      "영주시",
      "영천시",
      "예천군",
      "울릉군",
      "울진군",
      "의성군",
      "청도군",
      "청송군",
      "칠곡군",
      "포항시"
    ]
  },
  "Gyeongsangnam-do": {
    "code": 36,
    "sub": [
      "거제시",
      "거창군",
      "고성군",
      "김해시",
      "남해군",
      "마산시",
      "밀양시",
      "사천시",
      "산청군",
      "양산시",
      "의령군",
      "진주시",
      "진해시",
      "창녕군",
      "창원시",
      "통영시",
      "하동군",
      "함안군",
      "함양군",
      "합천군"
    ]
  },
  "Jeollabuk-do": {
    "code": 37,
    "sub": [
      "고창군",
      "군산시",
      "김제시",
      "남원시",
      "무주군",
      "부안군",
      "순창군",
      "완주군",
      "익산시",
      "임실군",
      "장수군",
      "전주시",
      "정읍시",
      "진안군"
    ]
  },
  "Jeollanam-do": {
    "code": 38,
    "sub": [
      "강진군",
      "고흥군",
      "곡성군",
      "광양시",
      "구례군",
      "나주시",
      "담양군",
      "목포시",
      "무안군",
      "보성군",
      "순천시",
      "신안군",
      "여수시",
      "영광군",
      "영암군",
      "완도군",
      "장성군",
      "장흥군",
      "진도군",
      "함평군",
      "해남군",
      "화순군"
    ]
  },
  "Jeju": {
    "code": 39,
    "sub": [
      "남제주군",
      "북제주군",
      "서귀포시",
      "제주시"
    ]
  }
};
