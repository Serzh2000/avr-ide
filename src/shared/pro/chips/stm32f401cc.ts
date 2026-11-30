// СГЕНЕРИРОВАНО scripts/build-chipdb.mjs — не править вручную.
// STM32F401CCU6: выводы и сигналы — STMicroelectronics/STM32_open_pin_data (BSD-3-Clause, © STMicroelectronics); память, макрос устройства, startup — cmsis-device-f4 (Apache-2.0).
/* eslint-disable */
import type { ChipRecord } from '../chipdb'

export const chip: ChipRecord = {
  id: "stm32f401cc", name: "STM32F401CCU6", family: "STM32F4", line: "STM32F401", core: "Cortex-M4", fpu: true, maxMHz: 84, dieId: "DIE423",
  flashKB: 256, ramKB: 64, voltage: [1.7,3.6], tempC: [-40,125],
  regions: [
    ["Flash",134217728,262144,"flash","адрес — CMSIS, объём — open-pin-data"],
    ["SRAM",536870912,65536,"ram","адрес — CMSIS, объём — open-pin-data"]
  ],
  packages: [
    { name: "UFQFPN48", part: "STM32F401CCUx", pins: [
     ["1","VBAT","power","",[]],
     ["2","PC13","io","ANTI_TAMP",[["RTC_AF1",-1]]],
     ["3","PC14","io","OSC32_IN",[["RCC_OSC32_IN",-1]]],
     ["4","PC15","io","OSC32_OUT",[["ADC1_EXTI15",-1],["RCC_OSC32_OUT",-1]]],
     ["5","PH0","io"," - OSC_IN",[["RCC_OSC_IN",-1]]],
     ["6","PH1","io"," - OSC_OUT",[["RCC_OSC_OUT",-1]]],
     ["7","NRST","reset","",[]],
     ["8","VSSA/VREF-","power","",[]],
     ["9","VREF+","power","",[]],
     ["10","PA0","io","WKUP",[["ADC1_IN0",-1],["SYS_WKUP",-1],["TIM2_CH1",1],["TIM2_ETR",1],["TIM5_CH1",2],["USART2_CTS",7]]],
     ["11","PA1","io","",[["ADC1_IN1",-1],["TIM2_CH2",1],["TIM5_CH2",2],["USART2_RTS",7]]],
     ["12","PA2","io","",[["ADC1_IN2",-1],["TIM2_CH3",1],["TIM5_CH3",2],["TIM9_CH1",3],["USART2_TX",7]]],
     ["13","PA3","io","",[["ADC1_IN3",-1],["TIM2_CH4",1],["TIM5_CH4",2],["TIM9_CH2",3],["USART2_RX",7]]],
     ["14","PA4","io","",[["ADC1_IN4",-1],["I2S3_WS",6],["SPI1_NSS",5],["SPI3_NSS",6],["USART2_CK",7]]],
     ["15","PA5","io","",[["ADC1_IN5",-1],["SPI1_SCK",5],["TIM2_CH1",1],["TIM2_ETR",1]]],
     ["16","PA6","io","",[["ADC1_IN6",-1],["SPI1_MISO",5],["TIM1_BKIN",1],["TIM3_CH1",2]]],
     ["17","PA7","io","",[["ADC1_IN7",-1],["SPI1_MOSI",5],["TIM1_CH1N",1],["TIM3_CH2",2]]],
     ["18","PB0","io","",[["ADC1_IN8",-1],["TIM1_CH2N",1],["TIM3_CH3",2]]],
     ["19","PB1","io","",[["ADC1_IN9",-1],["TIM1_CH3N",1],["TIM3_CH4",2]]],
     ["20","PB2","io","",[]],
     ["21","PB10","io","",[["I2C2_SCL",4],["I2S2_CK",5],["SPI2_SCK",5],["TIM2_CH3",1]]],
     ["22","VCAP1","power","",[]],
     ["23","VSS","power","",[]],
     ["24","VDD","power","",[]],
     ["25","PB12","io","",[["I2C2_SMBA",4],["I2S2_WS",5],["SPI2_NSS",5],["TIM1_BKIN",1]]],
     ["26","PB13","io","",[["I2S2_CK",5],["SPI2_SCK",5],["TIM1_CH1N",1]]],
     ["27","PB14","io","",[["I2S2_ext_SD",6],["SPI2_MISO",5],["TIM1_CH2N",1]]],
     ["28","PB15","io","",[["ADC1_EXTI15",-1],["I2S2_SD",5],["RTC_REFIN",0],["SPI2_MOSI",5],["TIM1_CH3N",1]]],
     ["29","PA8","io","",[["I2C3_SCL",4],["RCC_MCO_1",0],["TIM1_CH1",1],["USART1_CK",7],["USB_OTG_FS_SOF",10]]],
     ["30","PA9","io","",[["I2C3_SMBA",4],["TIM1_CH2",1],["USART1_TX",7],["USB_OTG_FS_VBUS",-1]]],
     ["31","PA10","io","",[["TIM1_CH3",1],["USART1_RX",7],["USB_OTG_FS_ID",10]]],
     ["32","PA11","io","",[["ADC1_EXTI11",-1],["TIM1_CH4",1],["USART1_CTS",7],["USART6_TX",8],["USB_OTG_FS_DM",10]]],
     ["33","PA12","io","",[["TIM1_ETR",1],["USART1_RTS",7],["USART6_RX",8],["USB_OTG_FS_DP",10]]],
     ["34","PA13","io","",[["SYS_JTMS-SWDIO",0]]],
     ["35","VSS","power","",[]],
     ["36","VDD","power","",[]],
     ["37","PA14","io","",[["SYS_JTCK-SWCLK",0]]],
     ["38","PA15","io","",[["ADC1_EXTI15",-1],["I2S3_WS",6],["SPI1_NSS",5],["SPI3_NSS",6],["SYS_JTDI",0],["TIM2_CH1",1],["TIM2_ETR",1]]],
     ["39","PB3","io","",[["I2C2_SDA",9],["I2S3_CK",6],["SPI1_SCK",5],["SPI3_SCK",6],["SYS_JTDO-SWO",0],["TIM2_CH2",1]]],
     ["40","PB4","io","",[["I2C3_SDA",9],["I2S3_ext_SD",7],["SPI1_MISO",5],["SPI3_MISO",6],["SYS_JTRST",0],["TIM3_CH1",2]]],
     ["41","PB5","io","",[["I2C1_SMBA",4],["I2S3_SD",6],["SPI1_MOSI",5],["SPI3_MOSI",6],["TIM3_CH2",2]]],
     ["42","PB6","io","",[["I2C1_SCL",4],["TIM4_CH1",2],["USART1_TX",7]]],
     ["43","PB7","io","",[["I2C1_SDA",4],["TIM4_CH2",2],["USART1_RX",7]]],
     ["44","BOOT0","boot","",[]],
     ["45","PB8","io","",[["I2C1_SCL",4],["TIM10_CH1",3],["TIM4_CH3",2]]],
     ["46","PB9","io","",[["I2C1_SDA",4],["I2S2_WS",5],["SPI2_NSS",5],["TIM11_CH1",3],["TIM4_CH4",2]]],
     ["47","VSS","power","",[]],
     ["48","VDD","power","",[]]
    ] }
  ],
  peripherals: ["ADC1","CRC","I2C1","I2C2","I2C3","I2S2","I2S3","IWDG","LIBJPEG","RTC","SPI1","SPI2","SPI3","TIM1","TIM2","TIM3","TIM4","TIM5","TIM9","TIM10","TIM11","USART1","USART2","USART6","USB_OTG_FS","WWDG","DMA"],
  files: { header: "stm32f401xc.h", define: "STM32F401xC", startup: "startup_stm32f401xc.s", cmsisRepo: "cmsis-device-f4", svd: "stm32f4/STM32F401.svd", openocd: "stm32f4x.cfg", linker: null },
  src: { pins: 'pins', memory: 'cmsis', files: 'cmsis', svd: 'svd', openocd: 'openocd' },
  notes: ["Имя скрипта компоновщика в проверенных примерах STM32Cube для этого кристалла не найдено — скрипт нужно генерировать по карте памяти","Объём Flash/RAM — из open-pin-data для варианта «STM32F401CC»; серийные кристаллы одной линейки могут отличаться объёмом","Целевой файл OpenOCD: имя файла проверено в openocd-org/openocd; применимость к конкретному кристаллу — по таблице OpenOCD, здесь не проверялась"]
}
