// СГЕНЕРИРОВАНО scripts/build-chipdb.mjs — не править вручную.
// STM32L432KCU6: выводы и сигналы — STMicroelectronics/STM32_open_pin_data (BSD-3-Clause, © STMicroelectronics); память, макрос устройства, startup — cmsis-device-l4 (Apache-2.0).
/* eslint-disable */
import type { ChipRecord } from '../chipdb'

export const chip: ChipRecord = {
  id: "stm32l432kc", name: "STM32L432KCU6", family: "STM32L4", line: "STM32L4x2", core: "Cortex-M4", fpu: true, maxMHz: 80, dieId: "DIE435",
  flashKB: 256, ramKB: 64, voltage: [1.71,3.6], tempC: [-40,85],
  regions: [
    ["Flash",134217728,262144,"flash","адрес — CMSIS, объём — open-pin-data"],
    ["SRAM1",536870912,49152,"ram","адрес и размер — макросы заголовка CMSIS"],
    ["SRAM2",268435456,16384,"ram","адрес и размер — макросы заголовка CMSIS"]
  ],
  packages: [
    { name: "UFQFPN32", part: "STM32L432KCUx", pins: [
     ["1","VDD","power","",[]],
     ["2","PC14","io","OSC32_IN (PC14)",[["RCC_OSC32_IN",-1]]],
     ["3","PC15","io","OSC32_OUT (PC15)",[["ADC1_EXTI15",-1],["RCC_OSC32_OUT",-1]]],
     ["4","NRST","reset","",[]],
     ["5","VDDA/VREF+","power","",[]],
     ["6","PA0","io","",[["ADC1_IN5",-1],["COMP1_INM",-1],["COMP1_OUT",12],["OPAMP1_VINP",-1],["RCC_CK_IN",-1],["RTC_TAMP2",-1],["SAI1_EXTCLK",13],["SYS_WKUP1",-1],["TIM2_CH1",1],["TIM2_ETR",14],["USART2_CTS",7]]],
     ["7","PA1","io","",[["ADC1_IN6",-1],["COMP1_INP",-1],["I2C1_SMBA",4],["OPAMP1_VINM",-1],["SPI1_SCK",5],["TIM15_CH1N",14],["TIM2_CH2",1],["USART2_DE",7],["USART2_RTS",7]]],
     ["8","PA2","io","",[["ADC1_IN7",-1],["COMP2_INM",-1],["COMP2_OUT",12],["LPUART1_TX",8],["QUADSPI_BK1_NCS",10],["RCC_LSCO",-1],["SYS_WKUP4",-1],["TIM15_CH1",14],["TIM2_CH3",1],["USART2_TX",7]]],
     ["9","PA3","io","",[["ADC1_IN8",-1],["COMP2_INP",-1],["LPUART1_RX",8],["OPAMP1_VOUT",-1],["QUADSPI_CLK",10],["SAI1_MCLK_A",13],["TIM15_CH2",14],["TIM2_CH4",1],["USART2_RX",7]]],
     ["10","PA4","io","",[["ADC1_IN9",-1],["COMP1_INM",-1],["COMP2_INM",-1],["DAC1_OUT1",-1],["LPTIM2_OUT",14],["SAI1_FS_B",13],["SPI1_NSS",5],["SPI3_NSS",6],["USART2_CK",7]]],
     ["11","PA5","io","",[["ADC1_IN10",-1],["COMP1_INM",-1],["COMP2_INM",-1],["DAC1_OUT2",-1],["LPTIM2_ETR",14],["SPI1_SCK",5],["TIM2_CH1",1],["TIM2_ETR",2]]],
     ["12","PA6","io","",[["ADC1_IN11",-1],["COMP1_OUT",6],["LPUART1_CTS",8],["QUADSPI_BK1_IO3",10],["SPI1_MISO",5],["TIM16_CH1",14],["TIM1_BKIN",1],["TIM1_BKIN_COMP2",12]]],
     ["13","PA7","io","",[["ADC1_IN12",-1],["COMP2_OUT",12],["I2C3_SCL",4],["QUADSPI_BK1_IO2",10],["SPI1_MOSI",5],["TIM1_CH1N",1]]],
     ["14","PB0","io","",[["ADC1_IN15",-1],["COMP1_OUT",12],["QUADSPI_BK1_IO1",10],["SAI1_EXTCLK",13],["SPI1_NSS",5],["TIM1_CH2N",1]]],
     ["15","PB1","io","",[["ADC1_IN16",-1],["COMP1_INM",-1],["LPTIM2_IN1",14],["LPUART1_DE",8],["LPUART1_RTS",8],["QUADSPI_BK1_IO0",10],["TIM1_CH3N",1]]],
     ["16","VSS","power","",[]],
     ["17","VDD","power","",[]],
     ["18","PA8","io","",[["LPTIM2_OUT",14],["RCC_MCO",0],["SAI1_SCK_A",13],["SWPMI1_IO",12],["TIM1_CH1",1],["USART1_CK",7]]],
     ["19","PA9","io","",[["DAC1_EXTI9",-1],["I2C1_SCL",4],["SAI1_FS_A",13],["TIM15_BKIN",14],["TIM1_CH2",1],["USART1_TX",7]]],
     ["20","PA10","io","",[["CRS_SYNC",10],["I2C1_SDA",4],["SAI1_SD_A",13],["TIM1_CH3",1],["USART1_RX",7]]],
     ["21","PA11","io","",[["ADC1_EXTI11",-1],["CAN1_RX",9],["COMP1_OUT",6],["SPI1_MISO",5],["TIM1_BKIN2",2],["TIM1_BKIN2_COMP1",12],["TIM1_CH4",1],["USART1_CTS",7],["USB_DM",10]]],
     ["22","PA12","io","",[["CAN1_TX",9],["SPI1_MOSI",5],["TIM1_ETR",1],["USART1_DE",7],["USART1_RTS",7],["USB_DP",10]]],
     ["23","PA13","io"," (JTMS-SWDIO)",[["IR_OUT",1],["SAI1_SD_B",13],["SWPMI1_TX",12],["SYS_JTMS-SWDIO",0],["USB_NOE",10]]],
     ["24","PA14","io"," (JTCK-SWCLK)",[["I2C1_SMBA",4],["LPTIM1_OUT",1],["SAI1_FS_B",13],["SWPMI1_RX",12],["SYS_JTCK-SWCLK",0]]],
     ["25","PA15","io"," (JTDI)",[["ADC1_EXTI15",-1],["SPI1_NSS",5],["SPI3_NSS",6],["SWPMI1_SUSPEND",12],["SYS_JTDI",0],["TIM2_CH1",1],["TIM2_ETR",2],["USART2_RX",3]]],
     ["26","PB3","io"," (JTDO-TRACESWO)",[["COMP2_INM",-1],["SAI1_SCK_B",13],["SPI1_SCK",5],["SPI3_SCK",6],["SYS_JTDO-SWO",0],["TIM2_CH2",1],["USART1_DE",7],["USART1_RTS",7]]],
     ["27","PB4","io"," (NJTRST)",[["COMP2_INP",-1],["I2C3_SDA",4],["SAI1_MCLK_B",13],["SPI1_MISO",5],["SPI3_MISO",6],["SYS_JTRST",0],["TSC_G2_IO1",9],["USART1_CTS",7]]],
     ["28","PB5","io","",[["COMP2_OUT",12],["I2C1_SMBA",4],["LPTIM1_IN1",1],["SAI1_SD_B",13],["SPI1_MOSI",5],["SPI3_MOSI",6],["TIM16_BKIN",14],["TSC_G2_IO2",9],["USART1_CK",7]]],
     ["29","PB6","io","",[["COMP2_INP",-1],["I2C1_SCL",4],["LPTIM1_ETR",1],["SAI1_FS_B",13],["TIM16_CH1N",14],["TSC_G2_IO3",9],["USART1_TX",7]]],
     ["30","PB7","io","",[["COMP2_INM",-1],["I2C1_SDA",4],["LPTIM1_IN2",1],["SYS_PVD_IN",-1],["TSC_G2_IO4",9],["USART1_RX",7]]],
     ["31","PH3","io","BOOT0",[]],
     ["32","VSS","power","",[]]
    ] }
  ],
  peripherals: ["ADC1","CAN1","COMP1","COMP2","CRC","DAC1","I2C1","I2C3","IRTIM","IWDG","LPTIM1","LPTIM2","LPUART1","OPAMP1","QUADSPI","RNG","RTC","SAI1","SPI1","SPI3","SWPMI1","TIM1","TIM2","TIM6","TIM7","TIM15","TIM16","TSC","USART1","USART2","USB","WWDG","DMA"],
  files: { header: "stm32l432xx.h", define: "STM32L432xx", startup: "startup_stm32l432xx.s", cmsisRepo: "cmsis-device-l4", svd: "stm32l4/STM32L432.svd", openocd: "stm32l4x.cfg", linker: null },
  src: { pins: 'pins', memory: 'cmsis', files: 'cmsis', svd: 'svd', openocd: 'openocd' },
  notes: ["Имя скрипта компоновщика в проверенных примерах STM32Cube для этого кристалла не найдено — скрипт нужно генерировать по карте памяти","Объём Flash/RAM — из open-pin-data для варианта «STM32L432KC»; серийные кристаллы одной линейки могут отличаться объёмом","Целевой файл OpenOCD: имя файла проверено в openocd-org/openocd; применимость к конкретному кристаллу — по таблице OpenOCD, здесь не проверялась"]
}
